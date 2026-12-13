import type { Express } from 'express';
import ExcelJS from 'exceljs';
import type { CellValue } from 'exceljs';
import request from 'supertest';
import type { Response as SupertestResponse } from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config.ts';
import { getDb } from '../src/db/index.ts';
import { MAX_CATEGORIES_PER_WISHLIST } from '../src/modules/categories/categories.service.ts';
import {
  MAX_IMPORT_GIFTS,
  TEMPLATE_CONTENT_TYPE,
  TEMPLATE_FILENAME,
  TEMPLATE_HEADERS,
  TEMPLATE_SHEET_NAME,
} from '../src/modules/wishlists/wishlist-import.service.ts';
import {
  authHeaders,
  bookRequest,
  createCategory,
  createGift,
  createTestApp,
  createWishlist,
  registerUser,
  resetAll,
  type AuthContext,
  type WishlistBody,
} from './helpers.ts';

let app: Express;

beforeEach(() => {
  resetAll();
  app = createTestApp();
});

interface ImportErrorItem {
  row?: number;
  column?: string;
  message: string;
}

interface WorkbookOptions {
  header?: readonly string[];
  extraSheets?: readonly string[];
}

/** Собирает xlsx-буфер с шапкой шаблона и переданными строками данных. */
async function xlsxBuffer(rows: CellValue[][] = [], options: WorkbookOptions = {}): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(TEMPLATE_SHEET_NAME);
  sheet.addRow([...(options.header ?? TEMPLATE_HEADERS)]);
  for (const row of rows) sheet.addRow(row);
  for (const name of options.extraSheets ?? []) workbook.addWorksheet(name);
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as unknown as Uint8Array);
}

/** Лист с объявленной огромной ячейкой: проверка размеров должна сработать ДО обхода. */
async function oversizedSheetBuffer(row: number, column: number): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(TEMPLATE_SHEET_NAME);
  sheet.addRow([...TEMPLATE_HEADERS]);
  sheet.getCell(row, column).value = 'x';
  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(buffer as unknown as Uint8Array);
}

/** Подменяет uncompressedSize первой записи центрального каталога zip (zip-bomb). */
function withInflatedUncompressedSize(buffer: Buffer, size: number): Buffer {
  const copy = Buffer.from(buffer);
  for (let index = 0; index <= copy.length - 4; index += 1) {
    if (copy.readUInt32LE(index) === 0x02014b50) {
      copy.writeUInt32LE(size, index + 24);
      return copy;
    }
  }
  throw new Error('central directory не найден');
}

function uploadImport(auth: AuthContext, wishlistId: string, buffer: Buffer, filename = 'gifts.xlsx') {
  return request(app)
    .post(`/api/me/wishlists/${wishlistId}/import`)
    .set(authHeaders(auth, true))
    .attach('file', buffer, { filename, contentType: TEMPLATE_CONTENT_TYPE });
}

function downloadTemplate(auth: AuthContext, wishlistId: string) {
  return request(app)
    .get(`/api/me/wishlists/${wishlistId}/import-template`)
    .set(authHeaders(auth))
    // Бинарный ответ: superagent отдаёт его буфером, а не текстом.
    .responseType('blob');
}

async function ownerWishlist(): Promise<{ auth: AuthContext; wishlist: WishlistBody }> {
  const auth = await registerUser(app);
  const wishlist = await createWishlist(app, auth, { title: 'Импорт подарков' });
  return { auth, wishlist };
}

async function ownerGifts(auth: AuthContext, wishlistId: string) {
  return request(app).get(`/api/me/wishlists/${wishlistId}`).set(authHeaders(auth));
}

function importErrors(response: SupertestResponse): ImportErrorItem[] {
  expect(response.body.error.code).toBe('IMPORT_INVALID');
  const details = response.body.error.details as { errors?: ImportErrorItem[] } | null;
  expect(details).not.toBeNull();
  expect(Array.isArray(details?.errors)).toBe(true);
  return details?.errors ?? [];
}

function hasError(errors: ImportErrorItem[], row: number | undefined, column?: string): boolean {
  return errors.some(
    (item) => item.row === row && (column === undefined || item.column === column),
  );
}

function countBookings(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS count FROM bookings').get() as { count: number };
  return row.count;
}

describe('шаблон импорта', () => {
  it('отдаёт xlsx с листом «Подарки», шапкой и подсказкой приоритета', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await downloadTemplate(auth, wishlist.id);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe(TEMPLATE_CONTENT_TYPE);
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="${TEMPLATE_FILENAME}"`,
    );
    expect(response.headers['cache-control']).toBe('no-store');
    expect(Buffer.isBuffer(response.body)).toBe(true);

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(response.body as unknown as ArrayBuffer);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([TEMPLATE_SHEET_NAME]);

    const sheet = workbook.worksheets[0];
    expect(sheet).toBeDefined();
    const header = TEMPLATE_HEADERS.map((_, index) =>
      String(sheet?.getCell(1, index + 1).value ?? ''),
    );
    expect(header).toEqual([...TEMPLATE_HEADERS]);

    // Шаблон — только шапка, без примеров-данных (иначе их бы импортировали).
    expect(sheet?.rowCount ?? 0).toBeLessThanOrEqual(1);

    // Подсказка в E1.
    const note = sheet?.getCell(1, 5).note;
    const noteText =
      typeof note === 'string' ? note : (note?.texts ?? []).map((part) => part.text).join('');
    expect(noteText).toContain('1 — самый неважный, 5 — самый важный, пусто — 3');

    // data validation 1–5 для колонки «Приоритет» (E).
    const validations = (
      sheet as unknown as {
        dataValidations: {
          model: Record<string, { type?: string; formulae?: unknown[]; allowBlank?: boolean }>;
        };
      }
    ).dataValidations.model;
    const entries = Object.entries(validations);
    const priorityValidation = entries.find(
      ([address]) => address.startsWith('E') || address.includes(':E'),
    );
    expect(priorityValidation).toBeDefined();
    expect(priorityValidation?.[1].type).toBe('list');
    expect(JSON.stringify(priorityValidation?.[1].formulae)).toContain('1,2,3,4,5');

    // Закреплена строка шапки.
    expect(sheet?.views.some((view) => view.state === 'frozen' && view.ySplit === 1)).toBe(true);
  });

  it('гостю → 401, чужой вишлист → 404', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const other = await registerUser(app);

    const guest = await request(app).get(`/api/me/wishlists/${wishlist.id}/import-template`);
    expect(guest.status).toBe(401);

    const foreign = await downloadTemplate(other, wishlist.id);
    expect(foreign.status).toBe(404);
  });

  it('лимит на скачивание шаблона: 11-й запрос за минуту → 429', async () => {
    const { auth, wishlist } = await ownerWishlist();
    for (let index = 0; index < 10; index += 1) {
      expect((await downloadTemplate(auth, wishlist.id)).status).toBe(200);
    }
    const limited = await downloadTemplate(auth, wishlist.id);
    expect(limited.status).toBe(429);
    const payload = Buffer.isBuffer(limited.body)
      ? (JSON.parse(limited.body.toString('utf8')) as { error?: { code?: string } })
      : (limited.body as { error?: { code?: string } });
    expect(payload.error?.code).toBe('TOO_MANY_REQUESTS');
  });
});

describe('импорт: успешный сценарий', () => {
  it('заменяет старые подарки и переносит все поля из файла', async () => {
    const { auth, wishlist } = await ownerWishlist();

    const existingCategory = await createCategory(app, auth, wishlist.id, 'Книги', '#7FAFE2');

    // Старый подарок с бронью: после импорта исчезнет вместе с бронью (каскад).
    const oldGift = await createGift(app, auth, wishlist.id, {
      title: 'Старый подарок',
      links: ['https://old.example.com/item'],
    });
    const booking = await bookRequest(app, wishlist.shareToken, oldGift.id, {
      name: 'Гость',
      email: 'guest@example.com',
    });
    expect(booking.status).toBe(201);

    // Предупреждение клиенту: активная бронь исчезнет вместе с подарком.
    const beforeImport = await ownerGifts(auth, wishlist.id);
    expect(beforeImport.body.bookingsActive).toBe(1);

    const buffer = await xlsxBuffer([
      // #, Название, Категория, Описание, Приоритет, Цена, Ссылки 1–5
      [1, 'Плед', 'Дом', 'Мягкий и тёплый', 1, '2 999,50', 'https://a.example/1', 'https://a.example/2'],
      [2, 'Книга', 'Книги', '', 5, 1000, 'https://b.example/1', 'https://b.example/1'],
      [3, 'Только название'],
    ]);

    const response = await uploadImport(auth, wishlist.id, buffer);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ imported: 3, categoriesCreated: 1 });

    const detail = await ownerGifts(auth, wishlist.id);
    expect(detail.status).toBe(200);
    expect(detail.body.bookingsActive).toBe(0);
    const gifts = detail.body.gifts as Array<Record<string, unknown>>;
    expect(gifts).toHaveLength(3);
    expect(gifts.map((gift) => gift.title)).toEqual(['Плед', 'Книга', 'Только название']);
    expect(gifts.some((gift) => gift.id === oldGift.id)).toBe(false);
    expect(countBookings()).toBe(0);

    // Excel 1 (самый неважный) → site 5; Excel 5 (самый важный) → site 1; пусто → 3.
    expect(gifts.map((gift) => gift.priority)).toEqual([5, 1, 3]);
    expect(gifts.map((gift) => gift.sortOrder)).toEqual([0, 1, 2]);
    expect(gifts.map((gift) => gift.status)).toEqual(['available', 'available', 'available']);
    expect(gifts.map((gift) => gift.currency)).toEqual(['RUB', 'RUB', 'RUB']);

    // Цена хранится в копейках: «2 999,50» → 299950.
    expect(gifts[0]?.priceMinor).toBe(299950);
    expect(gifts[1]?.priceMinor).toBe(100000);
    expect(gifts[2]?.priceMinor).toBeNull();

    expect(gifts[0]?.description).toBe('Мягкий и тёплый');
    expect(gifts[1]?.description).toBeNull();
    expect(gifts[2]?.description).toBeNull();

    // Ссылки: порядок сохранён, дубликаты внутри подарка убраны.
    expect(gifts[0]?.links).toEqual(['https://a.example/1', 'https://a.example/2']);
    expect(gifts[1]?.links).toEqual(['https://b.example/1']);
    expect(gifts[2]?.links).toEqual([]);

    // Категории: «Книги» переиспользована (id и цвет), «Дом» создана без цвета.
    const categories = detail.body.categories as Array<{ id: string; name: string; color: string | null }>;
    const books = categories.find((category) => category.name === 'Книги');
    expect(books?.id).toBe(existingCategory.id);
    expect(books?.color).toBe('#7FAFE2');
    const home = categories.find((category) => category.name === 'Дом');
    expect(home).toBeDefined();
    expect(home?.color).toBeNull();
    expect(categories).toHaveLength(2);

    const giftCategories = gifts[0]?.categories as Array<{ name: string }>;
    expect(giftCategories.map((category) => category.name)).toEqual(['Дом']);
    expect((gifts[2]?.categories as unknown[]).length).toBe(0);
  });

  it('берёт адрес из гиперссылки Excel, а не подпись', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([
        [1, 'Со ссылкой', '', '', 3, '', { text: 'Купить', hyperlink: 'https://shop.example/item' }],
      ]),
    );

    expect(response.status).toBe(200);
    const detail = await ownerGifts(auth, wishlist.id);
    const gift = (detail.body.gifts as Array<{ links: string[] }>)[0];
    expect(gift?.links).toEqual(['https://shop.example/item']);
  });

  it('сортирует подарки по возрастанию #, а не по порядку строк', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([
        [20, 'Двадцатый'],
        [3, 'Третий'],
        [10, 'Десятый'],
      ]),
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ imported: 3, categoriesCreated: 0 });
    const detail = await ownerGifts(auth, wishlist.id);
    expect((detail.body.gifts as Array<{ title: string }>).map((gift) => gift.title)).toEqual([
      'Третий',
      'Десятый',
      'Двадцатый',
    ]);
  });

  it('пропускает пустые строки внутри данных', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([
        [1, 'Первый'],
        [],
        [2, 'Второй'],
      ]),
    );

    expect(response.status).toBe(200);
    expect(response.body.imported).toBe(2);
    const detail = await ownerGifts(auth, wishlist.id);
    expect((detail.body.gifts as unknown[]).length).toBe(2);
  });

  it('гостю → 401, чужой вишлист → 404', async () => {
    const { wishlist } = await ownerWishlist();
    const other = await registerUser(app);
    const buffer = await xlsxBuffer([[1, 'Подарок']]);

    const guest = await request(app)
      .post(`/api/me/wishlists/${wishlist.id}/import`)
      .attach('file', buffer, { filename: 'gifts.xlsx', contentType: TEMPLATE_CONTENT_TYPE });
    expect(guest.status).toBe(401);

    const foreign = await uploadImport(other, wishlist.id, buffer);
    expect(foreign.status).toBe(404);
  });
});

describe('импорт: ошибки файла', () => {
  it('собирает все ошибки строк в details.errors и ничего не меняет', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const oldGift = await createGift(app, auth, wishlist.id, { title: 'Не трогать' });

    const buffer = await xlsxBuffer([
      ['', 'Без номера'], // 2: нет #
      [2, ''], // 3: нет названия
      [3, 'Дубль'], // 4
      [3, 'Дубль второй'], // 5: дубль #
      [5, 'Приоритет 0', '', '', 0], // 6: E
      [6, 'Приоритет 6', '', '', 6], // 7: E
      [7, 'Приоритет текст', '', '', 'важный'], // 8: E
      [8, 'Ссылка', '', '', 3, '', 'ftp://example.com'], // 9: G
      [9, 'Цена', '', '', 3, 'дорого'], // 10: F
      [10, 'Описание', '', 'x'.repeat(2001)], // 11: D
      [11, 'Категория', 'y'.repeat(41)], // 12: C
      [12, 'x'.repeat(201)], // 13: B
    ]);

    const response = await uploadImport(auth, wishlist.id, buffer);
    expect(response.status).toBe(400);
    const errors = importErrors(response);

    expect(hasError(errors, 2, 'A')).toBe(true);
    expect(hasError(errors, 3, 'B')).toBe(true);
    expect(hasError(errors, 5, 'A')).toBe(true);
    expect(errors.filter((item) => item.column === 'E').map((item) => item.row)).toEqual([6, 7, 8]);
    expect(hasError(errors, 9, 'G')).toBe(true);
    expect(hasError(errors, 10, 'F')).toBe(true);
    expect(hasError(errors, 11, 'D')).toBe(true);
    expect(hasError(errors, 12, 'C')).toBe(true);
    expect(hasError(errors, 13, 'B')).toBe(true);
    expect(errors.every((item) => item.message.length > 0)).toBe(true);

    // Откат: старые подарки не тронуты.
    const detail = await ownerGifts(auth, wishlist.id);
    expect(detail.body.gifts).toHaveLength(1);
    expect((detail.body.gifts as Array<{ id: string }>)[0]?.id).toBe(oldGift.id);
  });

  it('лишняя ячейка правее K → 400 с номером строки и колонкой', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([
        [1, 'Подарок', '', '', 3, '', '', '', '', '', '', 'лишнее'],
      ]),
    );

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(hasError(errors, 2, 'L')).toBe(true);
  });

  it('лишний лист → 400', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([[1, 'Подарок']], { extraSheets: ['Ещё лист'] }),
    );

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(errors.some((item) => item.message.includes('ровно один лист'))).toBe(true);
  });

  it('неверная шапка → 400 с ошибкой строки 1', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const header: string[] = [...TEMPLATE_HEADERS];
    header[1] = 'Наименование';
    const response = await uploadImport(auth, wishlist.id, await xlsxBuffer([[1, 'Подарок']], { header }));

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(hasError(errors, 1, 'B')).toBe(true);
  });

  it('не хватает столбцов шапки → 400', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([[1, 'Подарок']], { header: TEMPLATE_HEADERS.slice(0, 5) }),
    );

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(errors.length).toBeGreaterThanOrEqual(TEMPLATE_HEADERS.length - 5);
  });

  it('файл только с шапкой → 400 «нет подарков»', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(auth, wishlist.id, await xlsxBuffer([]));

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(errors.some((item) => item.message.toLowerCase().includes('нет подарков'))).toBe(true);
  });

  it('битый файл (не zip) → 400 с понятным сообщением', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      Buffer.from('это точно не книга Excel'),
      'broken.xlsx',
    );

    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('Файл не является книгой Excel (.xlsx).');
    importErrors(response);
  });

  it('не .xlsx имя файла → 400', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([[1, 'Подарок']]),
      'gifts.csv',
    );

    expect(response.status).toBe(400);
    importErrors(response);
  });

  it('больше 500 подарков → 400', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const rows = Array.from({ length: MAX_IMPORT_GIFTS + 1 }, (_, index) => [
      index + 1,
      `Подарок ${index + 1}`,
    ]);
    const response = await uploadImport(auth, wishlist.id, await xlsxBuffer(rows));

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(errors[0]?.message).toContain(String(MAX_IMPORT_GIFTS));
  });

  it('слишком большой файл → 413 PAYLOAD_TOO_LARGE', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const tooLarge = Buffer.alloc(config.MAX_UPLOAD_MB * 1024 * 1024 + 1024);
    const response = await uploadImport(auth, wishlist.id, tooLarge, 'big.xlsx');

    expect(response.status).toBe(413);
    expect(response.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('без файла → 400 IMPORT_INVALID', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const response = await request(app)
      .post(`/api/me/wishlists/${wishlist.id}/import`)
      .set(authHeaders(auth, true))
      .field('note', 'без файла');

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('IMPORT_INVALID');
  });

  it('слишком много новых категорий → ошибка ДО удаления подарков', async () => {
    const { auth, wishlist } = await ownerWishlist();
    for (let index = 0; index < MAX_CATEGORIES_PER_WISHLIST; index += 1) {
      await createCategory(app, auth, wishlist.id, `Категория ${index + 1}`);
    }
    const oldGift = await createGift(app, auth, wishlist.id, { title: 'Не трогать' });

    const response = await uploadImport(
      auth,
      wishlist.id,
      await xlsxBuffer([[1, 'Подарок', 'Новая категория']]),
    );

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    expect(errors.some((item) => item.message.includes(String(MAX_CATEGORIES_PER_WISHLIST)))).toBe(true);

    const detail = await ownerGifts(auth, wishlist.id);
    expect(detail.body.gifts).toHaveLength(1);
    expect((detail.body.gifts as Array<{ id: string }>)[0]?.id).toBe(oldGift.id);
    expect((detail.body.categories as unknown[]).length).toBe(MAX_CATEGORIES_PER_WISHLIST);
  });

  it('огромный объявленный rowCount → 400 без обхода всех строк', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const buffer = await oversizedSheetBuffer(100_000, 1);
    const startedAt = Date.now();
    const response = await uploadImport(auth, wishlist.id, buffer);

    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('Файл слишком большой для импорта.');
    importErrors(response);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
  });

  it('огромный объявленный columnCount → 400 без обхода всех колонок', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const buffer = await oversizedSheetBuffer(1, 1_000);
    const response = await uploadImport(auth, wishlist.id, buffer);

    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('Файл слишком большой для импорта.');
  });

  it('zip-бомба по распакованному размеру → 400', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const bomb = withInflatedUncompressedSize(await xlsxBuffer([[1, 'Подарок']]), 60 * 1024 * 1024);
    const response = await uploadImport(auth, wishlist.id, bomb);

    expect(response.status).toBe(400);
    expect(response.body.error.message).toBe('Файл слишком большой.');
    const errors = importErrors(response);
    expect(errors[0]?.message).toContain('после распаковки');
  });

  it('не раздувает «эхо» шапки в тексте ошибки', async () => {
    const { auth, wishlist } = await ownerWishlist();
    const header: string[] = [...TEMPLATE_HEADERS];
    header[1] = `${'A'.repeat(80)}\n\u0000`;
    const response = await uploadImport(auth, wishlist.id, await xlsxBuffer([[1, 'Подарок']], { header }));

    expect(response.status).toBe(400);
    const errors = importErrors(response);
    const headerError = errors.find((item) => item.row === 1 && item.column === 'B');
    expect(headerError).toBeDefined();
    expect(headerError?.message).toContain('…');
    expect(headerError?.message).not.toContain('\n');
  });
});
