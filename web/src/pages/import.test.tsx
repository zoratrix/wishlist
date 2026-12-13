import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { makeWishlist, mockApi, renderApp, TEST_USER } from '../test/helpers';
import type { ApiCall, MockHandler } from '../test/helpers';

const IMPORT_ROUTE = 'POST /api/me/wishlists/list-1/import';
const IMPORT_PATH = '/api/me/wishlists/list-1/import';
const TEMPLATE_PATH = '/api/me/wishlists/list-1/import-template';

function makeXlsxFile(name = 'подарки.xlsx'): File {
 return new File(['xlsx-bytes'], name, {
 type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 });
}

function mockSettingsPage(importHandler?: MockHandler) {
 return mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/wishlists/list-1': () => ({
 body: { wishlist: makeWishlist({ id: 'list-1' }), gifts: [], categories: [], bookingsActive: 0 },
 }),
 ...(importHandler ? { [IMPORT_ROUTE]: importHandler } : {}),
 });
}

function selectFile(file: File): void {
 fireEvent.change(screen.getByLabelText('Файл Excel (.xlsx)'), {
 target: { files: [file] },
 });
}

async function openImportDialog(): Promise<HTMLElement> {
 fireEvent.click(screen.getByRole('button', { name: 'Импортировать' }));
 return screen.findByRole('dialog');
}

function importPostCalls(calls: ApiCall[]): ApiCall[] {
 return calls.filter((call) => call.method === 'POST' && call.path === IMPORT_PATH);
}

describe('импорт подарков из Excel', () => {
 it('показывает объяснение формата, ссылку на шаблон и поле выбора файла', async () => {
 mockSettingsPage();

 renderApp('/app/lists/list-1/settings');

 expect(
 await screen.findByRole('heading', { level: 2, name: 'Импорт из Excel' }),
 ).toBeTruthy();
 expect(screen.getByText('Обязательны только колонки «#» и «Название».')).toBeTruthy();
 expect(screen.getByText(/Приоритет — от 1 до 5, где 1 — самый неважный/)).toBeTruthy();
 expect(screen.getByText(/пусто = 3 \(обычный\)/)).toBeTruthy();
 expect(screen.getByText('Цена указывается в рублях.')).toBeTruthy();
 expect(screen.getByText('Ссылок на подарок — до 5.')).toBeTruthy();
 expect(screen.getByText('Категории из файла создаются автоматически.')).toBeTruthy();

 const template = screen.getByRole('link', { name: 'Скачать шаблон Excel' });
 expect(template.getAttribute('href')).toBe(TEMPLATE_PATH);
 expect(template.hasAttribute('download')).toBe(true);

 expect(screen.getByLabelText('Файл Excel (.xlsx)')).toBeTruthy();
 });

 it('после подтверждения отправляет multipart POST и сообщает «Импортировано 2 подарка.»', async () => {
 const api = mockSettingsPage(() => ({ body: { imported: 2, categoriesCreated: 1 } }));
 const { queryClient } = renderApp('/app/lists/list-1/settings');
 await screen.findByRole('heading', { level: 2, name: 'Импорт из Excel' });
 const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

 selectFile(makeXlsxFile('подарки.xlsx'));
 expect(screen.getByText('Выбран файл: подарки.xlsx')).toBeTruthy();

 // Отмена в диалоге — запрос не уходит.
 const dialog = await openImportDialog();
 expect(
 within(dialog).getByRole('heading', { name: 'Импортировать из Excel?' }),
 ).toBeTruthy();
 expect(
 within(dialog).getByText(
 /Все текущие подарки в этом списке будут удалены и заменены подарками из файла\./,
 ),
 ).toBeTruthy();
 expect(within(dialog).getByText(/Это действие нельзя отменить\./)).toBeTruthy();
 fireEvent.click(within(dialog).getByRole('button', { name: 'Отмена' }));
 await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
 expect(importPostCalls(api.calls)).toHaveLength(0);

 // Подтверждение — только теперь уходит POST.
 const confirmDialog = await openImportDialog();
 fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Импортировать' }));

 expect(await screen.findByText('Импортировано 2 подарка.')).toBeTruthy();
 await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

 const postCalls = importPostCalls(api.calls);
 expect(postCalls).toHaveLength(1);
 const formData = postCalls[0]?.body as FormData;
 expect(formData).toBeInstanceOf(FormData);
 const sentFile = formData.get('file') as File;
 expect(sentFile.name).toBe('подарки.xlsx');

 // Файл и поле выбора возвращаются в исходное состояние.
 const input = screen.getByLabelText('Файл Excel (.xlsx)') as HTMLInputElement;
 expect(input.value).toBe('');
 expect(screen.queryByText(/Выбран файл:/)).toBeNull();

 const invalidatedKeys = invalidate.mock.calls.map((call) => JSON.stringify(call[0]?.queryKey));
 expect(invalidatedKeys).toContain(JSON.stringify(['wishlist', 'list-1']));
 expect(invalidatedKeys).toContain(JSON.stringify(['wishlists']));
 expect(invalidatedKeys).toContain(JSON.stringify(['feed']));
 });

 it('ошибка 400: показывает сообщение и строки details.errors', async () => {
 mockSettingsPage(() => ({
 status: 400,
 body: {
 error: {
 code: 'IMPORT_INVALID',
 message: 'Файл не похож на шаблон импорта.',
 details: {
 errors: [
 { row: 2, column: 'Название', message: 'Введите название подарка.' },
 { row: 3, message: 'Некорректная цена.' },
 ],
 },
 },
 },
 }));

 renderApp('/app/lists/list-1/settings');
 await screen.findByRole('heading', { level: 2, name: 'Импорт из Excel' });

 selectFile(makeXlsxFile('подарки.xlsx'));
 const dialog = await openImportDialog();
 fireEvent.click(within(dialog).getByRole('button', { name: 'Импортировать' }));

 expect(await screen.findByText('Файл не похож на шаблон импорта.')).toBeTruthy();
 expect(screen.getByText('Строка 2, «Название»: Введите название подарка.')).toBeTruthy();
 expect(screen.getByText('Строка 3: Некорректная цена.')).toBeTruthy();
 const alert = screen.getByRole('alert');
 expect(within(alert).getAllByRole('listitem')).toHaveLength(2);

 // Файл остаётся выбранным — можно исправить и повторить.
 expect(screen.getByText('Выбран файл: подарки.xlsx')).toBeTruthy();
 });

 it('файл не .xlsx не отправляется и показывает ошибку', async () => {
 const api = mockSettingsPage(() => ({ body: { imported: 1, categoriesCreated: 0 } }));

 renderApp('/app/lists/list-1/settings');
 await screen.findByRole('heading', { level: 2, name: 'Импорт из Excel' });

 selectFile(new File(['notes'], 'notes.txt', { type: 'text/plain' }));

 expect(screen.getByText('Нужен файл Excel с расширением .xlsx.')).toBeTruthy();
 const button = screen.getByRole('button', { name: 'Импортировать' }) as HTMLButtonElement;
 expect(button.disabled).toBe(true);
 fireEvent.click(button);
 expect(screen.queryByRole('dialog')).toBeNull();
 expect(importPostCalls(api.calls)).toHaveLength(0);
 });

 it('в диалоге предупреждает, что активные брони тоже удалятся', async () => {
 mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/wishlists/list-1': () => ({
 body: {
 wishlist: makeWishlist({ id: 'list-1' }),
 gifts: [],
 categories: [],
 bookingsActive: 1,
 },
 }),
 });

 renderApp('/app/lists/list-1/settings');
 await screen.findByRole('heading', { level: 2, name: 'Импорт из Excel' });

 selectFile(makeXlsxFile());
 const dialog = await openImportDialog();
 expect(
 within(dialog).getByText(/Сейчас забронировано подарков: 1 — их брони тоже будут удалены\./),
 ).toBeTruthy();
 });

 it.each([
 [1, 'Импортировано 1 подарок.'],
 [5, 'Импортировано 5 подарков.'],
 ])('склоняет «%i подарок»: %s', async (imported, expected) => {
 mockSettingsPage(() => ({ body: { imported, categoriesCreated: 0 } }));

 renderApp('/app/lists/list-1/settings');
 await screen.findByRole('heading', { level: 2, name: 'Импорт из Excel' });

 selectFile(makeXlsxFile());
 const dialog = await openImportDialog();
 fireEvent.click(within(dialog).getByRole('button', { name: 'Импортировать' }));

 expect(await screen.findByText(expected)).toBeTruthy();
 });
});
