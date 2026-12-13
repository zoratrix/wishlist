import ExcelJS from 'exceljs';
import type { Cell, CellValue, DataValidation, Worksheet } from 'exceljs';
import { AppError } from '../../errors.ts';
import { getDb } from '../../db/index.ts';
import { newId } from '../../lib/crypto.ts';
import type { WishlistRow } from '../../lib/rows.ts';
import { MAX_CATEGORIES_PER_WISHLIST } from '../categories/categories.service.ts';
import { touchWishlistActivity } from './wishlists.service.ts';

/**
 * Импорт подарков вишлиста из Excel и генерация шаблона.
 *
 * Главный принцип: сначала проверяем ВЕСЬ файл и только потом меняем базу.
 * Поэтому любая ошибка данных возвращает 400 IMPORT_INVALID с подробностями
 * (`details.errors`), а старые подарки остаются нетронутыми.
 */

export const TEMPLATE_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const TEMPLATE_FILENAME = 'wishlist-import-template.xlsx';
export const TEMPLATE_SHEET_NAME = 'Подарки';

/** Ровно эта шапка (A–K) в строке 1 — по ней же сверяется загружаемый файл. */
export const TEMPLATE_HEADERS = [
  '#',
  'Название',
  'Категория',
  'Описание',
  'Приоритет',
  'Цена',
  'Ссылка 1',
  'Ссылка 2',
  'Ссылка 3',
  'Ссылка 4',
  'Ссылка 5',
] as const;

const COLUMN_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'] as const;
const LINK_COLUMNS = 5;
const FIRST_LINK_COLUMN = 7; // G

export const MAX_IMPORT_GIFTS = 500;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_CATEGORY_NAME_LENGTH = 40;
const MAX_URL_LENGTH = 2000;
/**
 * Ровно столько строк/колонок готовы обойти: 500 подарков + шапка,
 * и A–K + небольшой запас, чтобы по-прежнему ловить «лишние ячейки».
 * Проверяется ДО обхода, чтобы файл с объявленными миллионом строк
 * или 16 384 колонками не подвесил сервер.
 */
const MAX_IMPORT_ROW_SCAN = MAX_IMPORT_GIFTS + 1;
const MAX_IMPORT_COLUMN_SCAN = TEMPLATE_HEADERS.length + 16;
/** Суммарный распакованный размер xlsx (zip-бомба не должна съесть память). */
const MAX_IMPORT_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

const PRIORITY_HINT = '1 — самый неважный, 5 — самый важный, пусто — 3';
const INVALID_FILE_MESSAGE = 'Файл не прошёл проверку. Исправьте ошибки и загрузите его снова.';

/** Одна ошибка файла: номер строки Excel и буква колонки — как в самом файле. */
export interface ImportRowError {
  row?: number;
  column?: string;
  message: string;
}

export interface ImportResult {
  imported: number;
  categoriesCreated: number;
}

interface ParsedImportGift {
  rowNumber: number;
  number: number;
  title: string;
  description: string | null;
  /** Приоритет из файла: 1 — самый неважный … 5 — самый важный. */
  excelPriority: number;
  priceMinor: number | null;
  links: string[];
  categoryName: string | null;
}

function importError(errors: ImportRowError[], message = INVALID_FILE_MESSAGE): AppError {
  return new AppError(400, 'IMPORT_INVALID', message, { errors });
}

/** Безопасный короткий текст ячейки для сообщения об ошибке. */
function printable(value: string, max = 50): string {
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

/** Число колонки → буква Excel (1 → A, 27 → AA). */
function columnLetter(columnNumber: number): string {
  let remaining = columnNumber;
  let result = '';
  while (remaining > 0) {
    const remainder = (remaining - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    remaining = Math.floor((remaining - 1) / 26);
  }
  return result;
}

function formulaResultText(result: CellValue): string {
  if (result === null || result === undefined) return '';
  if (typeof result === 'object') {
    if (result instanceof Date) return result.toISOString();
    if ('error' in result) return result.error;
    return '';
  }
  return String(result);
}

/** Текст ячейки для любых значений Excel (строка, число, формула, rich text). */
function cellValueText(value: CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value instanceof Date) return value.toISOString();
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('formula' in value || 'sharedFormula' in value) {
    return formulaResultText(value.result);
  }
  if ('text' in value) return value.text;
  if ('error' in value) return value.error;
  return '';
}

function cellText(cell: Cell): string {
  return cellValueText(cell.value);
}

/** Для ссылок: у гиперссылки Excel берём сам адрес, а не подпись. */
function cellUrlText(cell: Cell): string {
  const value = cell.value;
  if (typeof value === 'object' && value !== null && 'hyperlink' in value) {
    const hyperlink: unknown = value.hyperlink;
    if (typeof hyperlink === 'string') return hyperlink;
  }
  return cellText(cell);
}

function isBlankValue(value: CellValue): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

/** Числовое значение ячейки: число или результат формулы-числа. */
function numericCellValue(cell: Cell): number | null {
  const value = cell.value;
  if (typeof value === 'number') return value;
  if (typeof value === 'object' && value !== null && 'formula' in value) {
    const result: unknown = value.result;
    if (typeof result === 'number') return result;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Шаблон                                                              */
/* ------------------------------------------------------------------ */

const COLUMN_WIDTHS = [8, 36, 20, 40, 12, 14, 28, 28, 28, 28, 28];

const HEADER_FILL = 'FFF1F5F9';
const HEADER_BORDER_COLOR = 'FFCBD5E1';

/**
 * Шаблон импорта: один лист «Подарки», шапка с оформлением, ширины колонок,
 * закреплённая первая строка, подсказка к приоритету и выпадающий список 1–5.
 */
export async function buildImportTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Вишлист';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet(TEMPLATE_SHEET_NAME);
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
  sheet.columns = COLUMN_WIDTHS.map((width) => ({ width }));

  const headerRow = sheet.addRow([...TEMPLATE_HEADERS]);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FF1E293B' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
    cell.border = {
      top: { style: 'thin', color: { argb: HEADER_BORDER_COLOR } },
      left: { style: 'thin', color: { argb: HEADER_BORDER_COLOR } },
      bottom: { style: 'thin', color: { argb: HEADER_BORDER_COLOR } },
      right: { style: 'thin', color: { argb: HEADER_BORDER_COLOR } },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
  });

  // Подсказка к колонке «Приоритет» (E1).
  sheet.getCell(1, 5).note = `Приоритет: ${PRIORITY_HINT}.`;

  // Выпадающий список 1–5 для всех строк данных. Типы exceljs 4.4 не описывают
  // worksheet.dataValidations.add (хотя API есть), поэтому приводим тип точечно.
  const validations = (
    sheet as unknown as {
      dataValidations: { add(address: string, validation: DataValidation): void };
    }
  ).dataValidations;
  validations.add(`E2:E${MAX_IMPORT_GIFTS + 1}`, {
    type: 'list',
    allowBlank: true,
    formulae: ['"1,2,3,4,5"'],
    showInputMessage: true,
    promptTitle: 'Приоритет',
    prompt: `Приоритет: ${PRIORITY_HINT}.`,
    showErrorMessage: true,
    errorTitle: 'Приоритет',
    error: 'Укажите целое число от 1 до 5. Оставьте пусто для обычного приоритета (3).',
    errorStyle: 'stop',
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as unknown as Uint8Array);
}

/* ------------------------------------------------------------------ */
/* Импорт                                                              */
/* ------------------------------------------------------------------ */

/** Настоящий .xlsx — это zip: первые байты «PK\x03\x04». */
function looksLikeXlsxZip(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  );
}

/**
 * Суммарный распакованный размер файлов в zip по центральному каталогу.
 * Ничего не распаковываем — читаем только 4-байтовые поля size.
 * null — файл не похож на корректный zip.
 */
function readZipUncompressedSize(buffer: Buffer): number | null {
  const EOCD_SIGNATURE = 0x06054b50;
  const CENTRAL_SIGNATURE = 0x02014b50;
  const MIN_EOCD_SIZE = 22;
  if (buffer.length < MIN_EOCD_SIZE) return null;

  // Ищем End of Central Directory с конца (комментарий ≤ 65535 байт).
  let eocd = -1;
  const from = Math.max(0, buffer.length - MIN_EOCD_SIZE - 0xffff);
  for (let index = buffer.length - MIN_EOCD_SIZE; index >= from; index -= 1) {
    if (buffer.readUInt32LE(index) === EOCD_SIGNATURE) {
      eocd = index;
      break;
    }
  }
  if (eocd === -1) return null;

  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  let total = 0;

  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      return null;
    }
    total += buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return total;
}

function assertSheetSize(sheet: Worksheet): void {
  if (sheet.rowCount > MAX_IMPORT_ROW_SCAN || sheet.columnCount > MAX_IMPORT_COLUMN_SCAN) {
    throw importError(
      [
        {
          message:
            `В файле ${sheet.rowCount} строк и ${sheet.columnCount} колонок, а допустимо ` +
            `не больше ${MAX_IMPORT_GIFTS} строк с подарками и ${TEMPLATE_HEADERS.length} колонок (A–K).`,
        },
      ],
      'Файл слишком большой для импорта.',
    );
  }
}

function validateSheetCount(workbook: ExcelJS.Workbook): Worksheet {
  if (workbook.worksheets.length !== 1) {
    throw importError(
      [
        {
          message: `В файле должен быть ровно один лист с подарками, а найдено листов: ${workbook.worksheets.length}.`,
        },
      ],
      'В файле должен быть только один лист.',
    );
  }
  const sheet = workbook.worksheets[0];
  if (sheet === undefined) {
    throw importError([{ message: 'В файле нет листа с подарками.' }], 'В файле нет листа с подарками.');
  }
  return sheet;
}

function validateHeader(sheet: Worksheet): ImportRowError[] {
  const errors: ImportRowError[] = [];
  TEMPLATE_HEADERS.forEach((expected, index) => {
    const column = COLUMN_LETTERS[index] ?? columnLetter(index + 1);
    const actual = cellText(sheet.getCell(1, index + 1)).trim();
    if (actual !== expected) {
      errors.push({
        row: 1,
        column,
        message: `Неверная шапка: в колонке ${column} ожидается «${expected}», а найдено «${actual === '' ? 'пусто' : printable(actual)}».`,
      });
    }
  });
  return errors;
}

/** Непустые ячейки правее K — данные не должны выходить за таблицу. */
function collectExtraCells(sheet: Worksheet): ImportRowError[] {
  const errors: ImportRowError[] = [];
  const lastRow = Math.min(Math.max(sheet.rowCount, 1), MAX_IMPORT_ROW_SCAN);
  const lastColumn = Math.min(
    Math.max(sheet.columnCount, TEMPLATE_HEADERS.length),
    MAX_IMPORT_COLUMN_SCAN,
  );
  for (let rowNumber = 1; rowNumber <= lastRow; rowNumber += 1) {
    for (let columnNumber = TEMPLATE_HEADERS.length + 1; columnNumber <= lastColumn; columnNumber += 1) {
      if (isBlankValue(sheet.getCell(rowNumber, columnNumber).value)) continue;
      errors.push({
        row: rowNumber,
        column: columnLetter(columnNumber),
        message: 'Лишняя ячейка за пределами таблицы: заполняйте только колонки A–K.',
      });
    }
  }
  return errors;
}

function isDataRow(sheet: Worksheet, rowNumber: number): boolean {
  for (let columnNumber = 1; columnNumber <= TEMPLATE_HEADERS.length; columnNumber += 1) {
    if (!isBlankValue(sheet.getCell(rowNumber, columnNumber).value)) return true;
  }
  return false;
}

function parseNumberCell(cell: Cell): { ok: true; value: number } | { ok: false; message: string } {
  if (isBlankValue(cell.value)) {
    return { ok: false, message: 'Укажите номер # в колонке A.' };
  }
  let numeric: number | null = numericCellValue(cell);
  if (numeric === null) {
    const text = cellText(cell).trim();
    // Номер могут ввести в текстовом формате — принимаем целое из цифр.
    if (/^\+?\d+$/.test(text)) numeric = Number(text);
  }
  if (numeric === null || !Number.isInteger(numeric) || numeric <= 0) {
    return { ok: false, message: 'Номер # должен быть целым положительным числом.' };
  }
  return { ok: true, value: numeric };
}

function parsePriorityCell(cell: Cell): { ok: true; value: number } | { ok: false; message: string } {
  if (isBlankValue(cell.value)) return { ok: true, value: 3 };
  const numeric = numericCellValue(cell);
  if (numeric === null || !Number.isInteger(numeric) || numeric < 1 || numeric > 5) {
    return {
      ok: false,
      message: `Приоритет должен быть целым числом от 1 до 5 (${PRIORITY_HINT}).`,
    };
  }
  return { ok: true, value: numeric };
}

function parsePriceCell(cell: Cell): { ok: true; value: number | null } | { ok: false } {
  if (isBlankValue(cell.value)) return { ok: true, value: null };
  let rubles: number;
  const numeric = numericCellValue(cell);
  if (numeric !== null) {
    rubles = numeric;
  } else {
    // «2 999,50» → 2999.50: убираем пробелы (включая неразрывные), запятая — разделитель.
    const text = cellText(cell).trim().replace(/[\s\u00A0\u202F]/g, '').replace(',', '.');
    if (!/^\d+(?:\.\d+)?$/.test(text)) return { ok: false };
    rubles = Number(text);
  }
  if (!Number.isFinite(rubles) || rubles < 0) return { ok: false };
  const minor = Math.round(rubles * 100);
  if (!Number.isSafeInteger(minor)) return { ok: false };
  return { ok: true, value: minor };
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseLinks(sheet: Worksheet, rowNumber: number, errors: ImportRowError[]): string[] {
  const links: string[] = [];
  for (let index = 0; index < LINK_COLUMNS; index += 1) {
    const columnNumber = FIRST_LINK_COLUMN + index;
    const column = columnLetter(columnNumber);
    const url = cellUrlText(sheet.getCell(rowNumber, columnNumber)).trim();
    if (url === '') continue;
    if (url.length > MAX_URL_LENGTH) {
      errors.push({
        row: rowNumber,
        column,
        message: `Ссылка должна быть не длиннее ${MAX_URL_LENGTH} символов.`,
      });
      continue;
    }
    if (!isValidHttpUrl(url)) {
      errors.push({
        row: rowNumber,
        column,
        message: 'Ссылка должна начинаться с http:// или https://.',
      });
      continue;
    }
    links.push(url);
  }
  // Дубликаты внутри подарка убираем, порядок первого вхождения сохраняем.
  return [...new Set(links)];
}

function parseDataRows(sheet: Worksheet, errors: ImportRowError[]): ParsedImportGift[] {
  const gifts: ParsedImportGift[] = [];
  const numberToRow = new Map<number, number>();
  const lastRow = Math.min(sheet.rowCount, MAX_IMPORT_ROW_SCAN);

  for (let rowNumber = 2; rowNumber <= lastRow; rowNumber += 1) {
    if (!isDataRow(sheet, rowNumber)) continue;

    const number = parseNumberCell(sheet.getCell(rowNumber, 1));
    if (number.ok) {
      const firstRow = numberToRow.get(number.value);
      if (firstRow !== undefined) {
        errors.push({
          row: rowNumber,
          column: 'A',
          message: `Номер # ${number.value} уже указан в строке ${firstRow} — номера не должны повторяться.`,
        });
      } else {
        numberToRow.set(number.value, rowNumber);
      }
    } else {
      errors.push({ row: rowNumber, column: 'A', message: number.message });
    }

    const title = cellText(sheet.getCell(rowNumber, 2)).trim();
    if (title.length === 0) {
      errors.push({ row: rowNumber, column: 'B', message: 'Укажите название подарка в колонке B.' });
    } else if (title.length > MAX_TITLE_LENGTH) {
      errors.push({
        row: rowNumber,
        column: 'B',
        message: `Название подарка должно быть не длиннее ${MAX_TITLE_LENGTH} символов.`,
      });
    }

    const descriptionText = cellText(sheet.getCell(rowNumber, 4)).trim();
    if (descriptionText.length > MAX_DESCRIPTION_LENGTH) {
      errors.push({
        row: rowNumber,
        column: 'D',
        message: `Описание должно быть не длиннее ${MAX_DESCRIPTION_LENGTH} символов.`,
      });
    }

    const priority = parsePriorityCell(sheet.getCell(rowNumber, 5));
    if (!priority.ok) {
      errors.push({ row: rowNumber, column: 'E', message: priority.message });
    }

    const price = parsePriceCell(sheet.getCell(rowNumber, 6));
    if (!price.ok) {
      errors.push({
        row: rowNumber,
        column: 'F',
        message: 'Цена должна быть числом не меньше нуля, например 2 999,50.',
      });
    }

    const links = parseLinks(sheet, rowNumber, errors);

    const categoryName = cellText(sheet.getCell(rowNumber, 3)).trim();
    if (categoryName.length > MAX_CATEGORY_NAME_LENGTH) {
      errors.push({
        row: rowNumber,
        column: 'C',
        message: `Название категории должно быть не длиннее ${MAX_CATEGORY_NAME_LENGTH} символов.`,
      });
    }

    gifts.push({
      rowNumber,
      number: number.ok ? number.value : 0,
      title,
      description: descriptionText.length === 0 ? null : descriptionText,
      excelPriority: priority.ok ? priority.value : 3,
      priceMinor: price.ok ? price.value : null,
      links,
      categoryName: categoryName.length === 0 || categoryName.length > MAX_CATEGORY_NAME_LENGTH ? null : categoryName,
    });
  }

  return gifts;
}

function withCategories(gifts: ParsedImportGift[], wishlistId: string, errors: ImportRowError[]): {
  existingCategoryIds: Map<string, string>;
  newCategoryNames: string[];
} {
  const rows = getDb()
    .prepare('SELECT id, name FROM categories WHERE wishlist_id = ?')
    .all(wishlistId) as Array<{ id: string; name: string }>;
  const existingCategoryIds = new Map(rows.map((row) => [row.name, row.id]));

  const requested = new Set<string>();
  for (const gift of gifts) {
    if (gift.categoryName !== null) requested.add(gift.categoryName);
  }
  const newCategoryNames = [...requested].filter((name) => !existingCategoryIds.has(name));

  if (existingCategoryIds.size + newCategoryNames.length > MAX_CATEGORIES_PER_WISHLIST) {
    errors.push({
      message:
        `В списке уже ${existingCategoryIds.size} категорий, в файле ещё ${newCategoryNames.length} новых, ` +
        `а всего можно не больше ${MAX_CATEGORIES_PER_WISHLIST}. Уберите лишние категории из файла.`,
    });
  }
  return { existingCategoryIds, newCategoryNames };
}

function saveImportedGifts(
  wishlist: WishlistRow,
  gifts: ParsedImportGift[],
  existingCategoryIds: Map<string, string>,
  newCategoryNames: string[],
): ImportResult {
  const db = getDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const categoryIdsByName = new Map(existingCategoryIds);

  db.transaction(() => {
    // Старые подарки (вместе с бронями, ссылками и тегами — каскадом).
    db.prepare('DELETE FROM gifts WHERE wishlist_id = ?').run(wishlist.id);

    const insertCategory = db.prepare(
      'INSERT INTO categories (id, wishlist_id, name, color, created_at) VALUES (?, ?, ?, NULL, ?)',
    );
    for (const name of newCategoryNames) {
      const categoryId = newId();
      insertCategory.run(categoryId, wishlist.id, name, nowIso);
      categoryIdsByName.set(name, categoryId);
    }

    const insertGift = db.prepare(
      `INSERT INTO gifts
         (id, wishlist_id, title, description, price_minor, currency, priority, status,
          sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'RUB', ?, 'available', ?, ?, ?)`,
    );
    const insertLink = db.prepare(
      'INSERT INTO gift_links (id, gift_id, url, sort_order, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    const insertGiftCategory = db.prepare(
      'INSERT INTO gift_categories (gift_id, category_id) VALUES (?, ?)',
    );

    // sortOrder — по возрастанию #, а не по порядку строк в файле.
    const ordered = [...gifts].sort((left, right) => left.number - right.number || left.rowNumber - right.rowNumber);
    ordered.forEach((gift, index) => {
      const giftId = newId();
      insertGift.run(
        giftId,
        wishlist.id,
        gift.title,
        gift.description,
        gift.priceMinor,
        // Внутри сайта приоритет обратный: 1 — самый важный.
        6 - gift.excelPriority,
        index,
        nowIso,
        nowIso,
      );
      gift.links.forEach((url, linkIndex) => {
        insertLink.run(newId(), giftId, url, linkIndex, nowIso);
      });
      if (gift.categoryName !== null) {
        const categoryId = categoryIdsByName.get(gift.categoryName);
        if (categoryId !== undefined) insertGiftCategory.run(giftId, categoryId);
      }
    });

    touchWishlistActivity(wishlist.id, now);
  })();

  return { imported: gifts.length, categoriesCreated: newCategoryNames.length };
}

/**
 * Импортирует подарки из xlsx-файла. Файл проверяется целиком до изменений;
 * затем одной транзакцией заменяются все подарки списка.
 */
export async function importWishlistGifts(
  wishlist: WishlistRow,
  file: { buffer: Buffer; originalName: string },
): Promise<ImportResult> {
  if (!file.originalName.toLowerCase().endsWith('.xlsx')) {
    throw importError(
      [{ message: 'Загрузите файл Excel в формате .xlsx.' }],
      'Нужен файл Excel в формате .xlsx.',
    );
  }

  // .xlsx — это zip. Сначала проверяем сигнатуру (понятная ошибка для «не-xlsx»),
  // затем суммарный распакованный размер по центральному каталогу (zip-bomb).
  if (!looksLikeXlsxZip(file.buffer)) {
    throw importError(
      [{ message: 'Файл не является книгой Excel (.xlsx).' }],
      'Файл не является книгой Excel (.xlsx).',
    );
  }
  const unpacked = readZipUncompressedSize(file.buffer);
  if (unpacked === null) {
    throw importError(
      [{ message: 'Файл не является корректной книгой Excel (.xlsx).' }],
      'Не удалось прочитать файл.',
    );
  }
  if (unpacked > MAX_IMPORT_UNCOMPRESSED_BYTES) {
    throw importError(
      [{ message: 'Файл слишком большой после распаковки — сохраните только нужные листы.' }],
      'Файл слишком большой.',
    );
  }

  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(file.buffer as unknown as ArrayBuffer);
  } catch {
    throw importError(
      [{ message: 'Не удалось прочитать файл. Убедитесь, что это книга Excel в формате .xlsx.' }],
      'Не удалось прочитать файл.',
    );
  }

  const sheet = validateSheetCount(workbook);
  // Проверка размеров ДО обхода ячеек: большой объявленный лист не должен
  // приводить к миллиардам итераций в collectExtraCells/parseDataRows.
  assertSheetSize(sheet);

  const headerErrors = validateHeader(sheet);
  if (headerErrors.length > 0) {
    throw importError(headerErrors, 'Шапка файла не совпадает с шаблоном.');
  }

  const errors: ImportRowError[] = collectExtraCells(sheet);
  const gifts = parseDataRows(sheet, errors);

  if (gifts.length === 0 && errors.length === 0) {
    errors.push({ message: 'В файле нет подарков: заполните хотя бы одну строку под шапкой.' });
  }
  if (gifts.length > MAX_IMPORT_GIFTS) {
    throw importError(
      [{ message: `За один раз можно загрузить не больше ${MAX_IMPORT_GIFTS} подарков, а в файле ${gifts.length}.` }],
      'Слишком много подарков в файле.',
    );
  }

  const { existingCategoryIds, newCategoryNames } = withCategories(gifts, wishlist.id, errors);

  if (errors.length > 0) {
    throw importError(errors);
  }

  return saveImportedGifts(wishlist, gifts, existingCategoryIds, newCategoryNames);
}
