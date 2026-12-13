import { useId, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiUpload, ApiError, errorMessage } from '../lib/api';
import { giftsCountLabel } from '../lib/format';
import { Button, buttonClasses } from './button';
import { ConfirmDialog } from './confirm-dialog';
import { Notice } from './notice';

/** Ответ сервера на импорт: сколько подарков и категорий создано. */
interface ImportResponse {
 imported: number;
 categoriesCreated: number;
}

interface ImportErrorItem {
 row?: unknown;
 column?: unknown;
 message?: unknown;
}

interface PanelNotice {
 kind: 'success' | 'error';
 text: string;
 details?: string[];
}

const MAX_ERROR_LINES = 10;

const HINT = 'text-sm font-medium text-muted';
const RULE = 'mt-3 list-disc space-y-1 pl-5 text-sm font-medium text-muted';

/** details ошибки импорта → строки «строка/колонка/сообщение» для Notice. */
function importErrorLines(details: unknown): string[] {
 if (typeof details !== 'object' || details === null) {
 return [];
 }
 const errors = (details as { errors?: unknown }).errors;
 if (!Array.isArray(errors)) {
 return [];
 }

 const lines: string[] = [];
 for (const item of errors) {
 if (typeof item !== 'object' || item === null) {
 continue;
 }
 const { row, column, message } = item as ImportErrorItem;
 const where: string[] = [];
 if (typeof row === 'number') {
 where.push(`Строка ${row}`);
 }
 if (typeof column === 'string' && column !== '') {
 where.push(`«${column}»`);
 }
 const text = typeof message === 'string' && message !== '' ? message : 'Ошибка в файле.';
 lines.push(where.length > 0 ? `${where.join(', ')}: ${text}` : text);
 }

 const visible = lines.slice(0, MAX_ERROR_LINES);
 if (lines.length > MAX_ERROR_LINES) {
 visible.push(`…и ещё ${lines.length - MAX_ERROR_LINES}.`);
 }
 return visible;
}

function hasXlsxExtension(file: File): boolean {
 return file.name.toLowerCase().endsWith('.xlsx');
}

export interface WishlistImportPanelProps {
 listId: string;
 /** Сколько активных броней исчезнет вместе с подарками (предупреждение). */
 activeBookings?: number;
}

/**
 * Импорт подарков из Excel в настройках списка: шаблон, выбор файла и
 * подтверждение замены всех текущих подарков. Только после подтверждения
 * уходит multipart POST.
 */
export function WishlistImportPanel({ listId, activeBookings = 0 }: WishlistImportPanelProps) {
 const queryClient = useQueryClient();
 const fileInputRef = useRef<HTMLInputElement>(null);
 const headingId = useId();
 const fileInputId = useId();
 const [file, setFile] = useState<File | null>(null);
 const [fileError, setFileError] = useState<string | null>(null);
 const [notice, setNotice] = useState<PanelNotice | null>(null);
 const [isConfirming, setIsConfirming] = useState(false);

 const importMutation = useMutation<ImportResponse, ApiError, File>({
 mutationFn: (target) => {
 const formData = new FormData();
 formData.append('file', target);
 return apiUpload<ImportResponse>(`/me/wishlists/${encodeURIComponent(listId)}/import`, formData);
 },
 onSuccess: (data) => {
 setIsConfirming(false);
 setFile(null);
 setFileError(null);
 if (fileInputRef.current) {
 fileInputRef.current.value = '';
 }
 setNotice({ kind: 'success', text: `Импортировано ${giftsCountLabel(data.imported)}.` });
 void queryClient.invalidateQueries({ queryKey: ['wishlist', listId] });
 void queryClient.invalidateQueries({ queryKey: ['wishlists'] });
 void queryClient.invalidateQueries({ queryKey: ['feed'] });
 },
 onError: (error) => {
 setIsConfirming(false);
 setNotice({
 kind: 'error',
 text: errorMessage(error),
 details: importErrorLines(error.details),
 });
 },
 });

 const isPending = importMutation.isPending;

 function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
 setNotice(null);
 setFileError(null);
 const next = event.target.files?.[0] ?? null;
 if (next === null) {
 setFile(null);
 return;
 }
 if (!hasXlsxExtension(next)) {
 setFile(null);
 setFileError('Нужен файл Excel с расширением .xlsx.');
 event.target.value = '';
 return;
 }
 setFile(next);
 }

 return (
 <section
 aria-labelledby={headingId}
 className="mt-8 rounded-2xl border border-ink bg-card p-4 md:p-5"
 >
 <h2 id={headingId} className="text-base font-semibold tracking-tight text-ink">
 Импорт из Excel
 </h2>
 <p className={`mt-1 ${HINT}`}>
 Загрузите подарки из файла .xlsx по шаблону. Импорт заменяет содержимое списка.
 </p>

 <ul className={RULE}>
 <li>Обязательны только колонки «#» и «Название».</li>
 <li>
 Приоритет — от 1 до 5, где 1 — самый неважный, 5 — самый важный; пусто = 3
 (обычный).
 </li>
 <li>Цена указывается в рублях.</li>
 <li>Ссылок на подарок — до 5.</li>
 <li>Категории из файла создаются автоматически.</li>
 </ul>

 {/* «Наклейка» с предупреждением об удалении текущих подарков. */}
 <div className="mt-3 flex items-start gap-2.5 rounded-2xl border border-ink bg-powder-soft p-3">
 <span
 aria-hidden="true"
 className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-ink bg-card text-xs font-semibold leading-none"
 >
 !
 </span>
 <p className="min-w-0 flex-1 text-sm font-semibold text-ink">
 Все текущие подарки списка будут удалены и заменены подарками из файла —
 в шаблоне должен быть полный список.
 </p>
 </div>

 <a
 href={`/api/me/wishlists/${encodeURIComponent(listId)}/import-template`}
 download="шаблон-подарков.xlsx"
 className={[buttonClasses('secondary', 'sm'), 'mt-4'].join(' ')}
 >
 Скачать шаблон Excel
 </a>

 <div className="mt-4">
 <label htmlFor={fileInputId} className="block text-sm font-semibold tracking-wide text-ink">
 Файл Excel (.xlsx)
 </label>
 <input
 id={fileInputId}
 ref={fileInputRef}
 type="file"
 accept=".xlsx"
 disabled={isPending}
 onChange={handleFileChange}
 className="nb-focus mt-1 block w-full max-w-full rounded-lg border border-line bg-card px-3 py-2 text-sm font-medium text-ink file:mr-3 file:rounded-full file:border-0 file:bg-accent-soft file:px-3 file:py-1.5 file:text-sm file:font-semibold file:text-ink disabled:opacity-70"
 />
 {file ? (
 <p className="mt-2 text-sm font-medium text-ink">Выбран файл: {file.name}</p>
 ) : null}
 {fileError ? (
 <p role="alert" className="mt-2 text-sm font-semibold text-danger">
 {fileError}
 </p>
 ) : null}
 </div>

 <Button
 type="button"
 className="mt-4"
 loading={isPending}
 disabled={file === null}
 onClick={() => {
 setNotice(null);
 setIsConfirming(true);
 }}
 >
 Импортировать
 </Button>

 {notice ? (
 <div className="mt-3">
 <Notice
 kind={notice.kind}
 onClose={() => {
 setNotice(null);
 }}
 >
 <span className="block">{notice.text}</span>
 {notice.details && notice.details.length > 0 ? (
 <span role="list" className="mt-1 block space-y-0.5 text-xs font-medium">
 {notice.details.map((line, index) => (
 <span key={index} role="listitem" className="block">
 {line}
 </span>
 ))}
 </span>
 ) : null}
 </Notice>
 </div>
 ) : null}

 <ConfirmDialog
 open={isConfirming}
 title="Импортировать из Excel?"
 message={`Все текущие подарки в этом списке будут удалены и заменены подарками из файла.${
 activeBookings > 0
 ? ` Сейчас забронировано подарков: ${activeBookings} — их брони тоже будут удалены.`
 : ''
 } Это действие нельзя отменить.`}
 confirmLabel="Импортировать"
 pending={isPending}
 onCancel={() => {
 if (!isPending) {
 setIsConfirming(false);
 }
 }}
 onConfirm={() => {
 if (file !== null) {
 importMutation.mutate(file);
 }
 }}
 />
 </section>
 );
}
