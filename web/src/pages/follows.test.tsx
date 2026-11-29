import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { FollowedWishlistDTO, FollowUserDTO } from '../lib/types';
import { makeWishlist, mockApi, renderApp, TEST_USER } from '../test/helpers';

const anna: FollowUserDTO = {
 id: 'u1',
 username: 'anna',
 displayName: 'Анна',
 bio: 'Люблю подарки',
 avatarPath: null,
 followedAt: '2026-11-13T10:00:00.000Z',
};

const boris: FollowUserDTO = {
 id: 'u2',
 username: 'boris',
 displayName: 'Борис',
 bio: null,
 avatarPath: null,
 followedAt: '2026-11-13T11:00:00.000Z',
};

describe('мои подписчики', () => {
 it('рендерит список и позволяет удалить подписчика', async () => {
 let users = [anna, boris];

 const { calls } = mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/followers': () => ({ body: { users, total: users.length } }),
 'DELETE /api/me/followers/u2': () => {
 users = users.filter((user) => user.id !== 'u2');
 return { status: 204 };
 },
 });

 renderApp('/app/followers');

 expect(await screen.findByRole('heading', { level: 1, name: 'Мои подписчики' })).toBeTruthy();
 expect(await screen.findByText('Борис')).toBeTruthy();
 const annaLink = screen
 .getAllByRole('link', { name: 'Анна' })
 .find((link) => link.getAttribute('href') === '/u/anna');
 expect(annaLink).toBeTruthy();
 expect(screen.getByText('@boris')).toBeTruthy();

 fireEvent.click(screen.getAllByRole('button', { name: 'Удалить подписчика' })[1] as HTMLElement);
 const dialog = await screen.findByRole('dialog');
 expect(within(dialog).getByText(/больше не будет видеть списки/)).toBeTruthy();
 fireEvent.click(within(dialog).getByRole('button', { name: 'Удалить подписчика' }));

 expect(await screen.findByText('Готово: Борис.')).toBeTruthy();
 expect(
 calls.some((call) => call.method === 'DELETE' && call.path === '/api/me/followers/u2'),
 ).toBe(true);
 });

 it('пустое состояние и счётчик 0', async () => {
 mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/followers': () => ({ body: { users: [], total: 0 } }),
 });

 renderApp('/app/followers');

 expect(await screen.findByText('Пока нет подписчиков')).toBeTruthy();
 expect(screen.getByText('0')).toBeTruthy();
 });
});

describe('мои подписки', () => {
 it('рендерит список и позволяет отписаться', async () => {
 let users = [anna, boris];

 const { calls } = mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/following': () => ({ body: { users, total: users.length } }),
 'GET /api/me/wishlist-follows': () => ({ body: { wishlists: [], total: 0 } }),
 'DELETE /api/users/anna/follow': () => {
 users = users.filter((user) => user.username !== 'anna');
 return { body: { isFollowing: false } };
 },
 });

 renderApp('/app/following');

 expect(await screen.findByRole('heading', { level: 1, name: 'Мои подписки' })).toBeTruthy();
 expect(await screen.findByText('Борис')).toBeTruthy();
 const annaLink = screen
 .getAllByRole('link', { name: 'Анна' })
 .find((link) => link.getAttribute('href') === '/u/anna');
 expect(annaLink).toBeTruthy();

 fireEvent.click(screen.getAllByRole('button', { name: 'Отписаться' })[0] as HTMLElement);
 const dialog = await screen.findByRole('dialog');
 expect(within(dialog).getByText(/Перестать следить/)).toBeTruthy();
 fireEvent.click(within(dialog).getByRole('button', { name: 'Отписаться' }));

 expect(await screen.findByText('Готово: Анна.')).toBeTruthy();
 expect(
 calls.some((call) => call.method === 'DELETE' && call.path === '/api/users/anna/follow'),
 ).toBe(true);
 });

 it('пустое состояние', async () => {
 mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/following': () => ({ body: { users: [], total: 0 } }),
 'GET /api/me/wishlist-follows': () => ({ body: { wishlists: [], total: 0 } }),
 });

 renderApp('/app/following');

 expect(await screen.findByText('Пока нет подписок')).toBeTruthy();
 });
});

describe('навигация и профиль', () => {
 it('в навигации есть «Подписки», в профиле — ссылки и счётчики', async () => {
 mockApi({
 'GET /api/auth/me': () => ({
 body: { user: { ...TEST_USER, followersCount: 5, followingCount: 4 } },
 }),
 });

 renderApp('/app/profile');

 expect(await screen.findByRole('heading', { level: 1, name: 'Анна' })).toBeTruthy();
 expect(
 screen.getByRole('link', { name: 'Редактировать профиль' }).getAttribute('href'),
 ).toBe('/app/profile/edit');
 expect(screen.getByRole('link', { name: 'Подписчики: 5' }).getAttribute('href')).toBe(
 '/app/followers',
 );
 expect(screen.getByRole('link', { name: 'Подписки: 4' }).getAttribute('href')).toBe(
 '/app/following',
 );
 expect(
 screen.getByRole('heading', { level: 2, name: 'Мои вишлисты' }),
 ).toBeTruthy();
 // В навигации тоже есть «Подписки».
 expect(screen.getAllByRole('link', { name: 'Подписки' }).length).toBeGreaterThan(0);
 });
});

describe('вкладки «Профили» и «Вишлисты»', () => {
 const birthdayList: FollowedWishlistDTO = {
 ...makeWishlist({
 id: 'list-1',
 title: 'День рождения',
 shareToken: 'anna-birthday-2026',
 giftCount: 3,
 }),
 owner: { username: 'anna', displayName: 'Анна', avatarPath: null },
 followedAt: '2026-11-14T10:00:00.000Z',
 };

 const booksList: FollowedWishlistDTO = {
 ...makeWishlist({
 id: 'list-2',
 title: 'Книги',
 shareToken: 'anna-books',
 giftCount: 5,
 }),
 owner: { username: 'anna', displayName: 'Анна', avatarPath: null },
 followedAt: '2026-11-14T11:00:00.000Z',
 };

 it('переключает вкладки со счётчиками и показывает карточки вишлистов', async () => {
 mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/following': () => ({ body: { users: [anna], total: 1 } }),
 'GET /api/me/wishlist-follows': () => ({
 body: { wishlists: [birthdayList, booksList], total: 2 },
 }),
 });

 renderApp('/app/following');
 expect(await screen.findByRole('heading', { level: 1, name: 'Мои подписки' })).toBeTruthy();

 const profilesTab = screen.getByRole('tab', { name: 'Профили' });
 const wishlistsTab = screen.getByRole('tab', { name: 'Вишлисты' });
 expect(profilesTab.getAttribute('aria-selected')).toBe('true');
 expect(wishlistsTab.getAttribute('aria-selected')).toBe('false');

 // По умолчанию — текущее поведение со списком профилей.
 expect(await screen.findByText('@anna')).toBeTruthy();
 expect(screen.queryByText('Книги')).toBeNull();

 // Счётчики вкладок: 1 профиль и 2 вишлиста.
 await waitFor(() => {
 expect(within(screen.getByRole('tab', { name: 'Профили' })).getByText('1')).toBeTruthy();
 expect(within(screen.getByRole('tab', { name: 'Вишлисты' })).getByText('2')).toBeTruthy();
 });

 fireEvent.click(wishlistsTab);
 expect(wishlistsTab.getAttribute('aria-selected')).toBe('true');
 expect(profilesTab.getAttribute('aria-selected')).toBe('false');

 expect(await screen.findByText('Книги')).toBeTruthy();
 expect(screen.getByText('День рождения')).toBeTruthy();
 const booksLink = screen.getByText('Книги').closest('a');
 expect(booksLink?.getAttribute('href')).toBe('/w/anna-books');
 expect(screen.getByText('День рождения').closest('a')?.getAttribute('href')).toBe(
 '/w/anna-birthday-2026',
 );
 // Список профилей на вкладке вишлистов не показывается.
 expect(screen.queryByText('@anna')).toBeNull();
 });

 it('отписывается от вишлиста с подтверждением', async () => {
 let wishlists = [birthdayList, booksList];

 const { calls } = mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/following': () => ({ body: { users: [], total: 0 } }),
 'GET /api/me/wishlist-follows': () => ({
 body: { wishlists, total: wishlists.length },
 }),
 'DELETE /api/w/anna-books/follow': () => {
 wishlists = wishlists.filter((wishlist) => wishlist.id !== 'list-2');
 return { body: { isFollowing: false } };
 },
 });

 renderApp('/app/following');
 await screen.findByRole('heading', { level: 1, name: 'Мои подписки' });
 fireEvent.click(screen.getByRole('tab', { name: 'Вишлисты' }));

 await screen.findByText('Книги');
 // По кнопке на каждой карточке: у «Дня рождения» и «Книг».
 const cardButtons = screen.getAllByRole('button', { name: 'Отписаться' });
 expect(cardButtons).toHaveLength(2);
 fireEvent.click(cardButtons[1] as HTMLElement);

 const dialog = await screen.findByRole('dialog');
 expect(within(dialog).getByText(/Перестать следить за списком «Книги»/)).toBeTruthy();
 fireEvent.click(within(dialog).getByRole('button', { name: 'Отписаться' }));

 expect(await screen.findByText('Готово: «Книги».')).toBeTruthy();
 expect(
 calls.some((call) => call.method === 'DELETE' && call.path === '/api/w/anna-books/follow'),
 ).toBe(true);
 await waitFor(() => expect(screen.queryByText('Книги')).toBeNull());
 });

 it('пустое состояние вкладки «Вишлисты»', async () => {
 mockApi({
 'GET /api/auth/me': () => ({ body: { user: TEST_USER } }),
 'GET /api/me/following': () => ({ body: { users: [], total: 0 } }),
 'GET /api/me/wishlist-follows': () => ({ body: { wishlists: [], total: 0 } }),
 });

 renderApp('/app/following');
 await screen.findByRole('heading', { level: 1, name: 'Мои подписки' });
 fireEvent.click(screen.getByRole('tab', { name: 'Вишлисты' }));

 expect(await screen.findByText('Пока нет подписок на вишлисты')).toBeTruthy();
 expect(screen.getByText(/нажмите «Следить за списком»/)).toBeTruthy();
 });
});
