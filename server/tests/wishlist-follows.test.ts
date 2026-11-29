import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../src/db/index.ts';
import { appliedMigrationNames } from '../src/db/migrate.ts';
import {
  authHeaders,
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

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'db',
  'migrations',
);

async function makeUsers(): Promise<{ owner: AuthContext; stranger: AuthContext }> {
  const owner = await registerUser(app, {}, '10.12.0.1');
  const stranger = await registerUser(app, {}, '10.12.0.2');
  return { owner, stranger };
}

function followList(viewer: AuthContext, token: string) {
  return request(app).post(`/api/w/${token}/follow`).set(authHeaders(viewer, true));
}

function unfollowList(viewer: AuthContext, token: string) {
  return request(app).delete(`/api/w/${token}/follow`).set(authHeaders(viewer, true));
}

function listFollows(viewer: AuthContext | null) {
  const builder = request(app).get('/api/me/wishlist-follows');
  if (viewer !== null) builder.set(authHeaders(viewer));
  return builder;
}

function publicWishlist(token: string, viewer: AuthContext | null = null) {
  const builder = request(app).get(`/api/w/${token}`);
  if (viewer !== null) builder.set(authHeaders(viewer));
  return builder;
}

async function followProfile(follower: AuthContext, target: AuthContext): Promise<void> {
  const response = await request(app)
    .post(`/api/users/${target.user.username}/follow`)
    .set(authHeaders(follower, true));
  expect(response.status).toBe(200);
}

describe('POST /api/w/:shareToken/follow — подписка на вишлист', () => {
  it('гость → 401', async () => {
    const { owner } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });

    const response = await request(app).post(`/api/w/${wishlist.shareToken}/follow`);
    expect(response.status).toBe(401);
  });

  it('владелец не может подписаться на свой список → 400 CANNOT_FOLLOW_OWN_LIST', async () => {
    const { owner } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });

    const response = await followList(owner, wishlist.shareToken);
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('CANNOT_FOLLOW_OWN_LIST');
    expect(response.body.error.message).toBe('Нельзя подписаться на свой вишлист.');
  });

  it('несуществующий токен → 404', async () => {
    const { stranger } = await makeUsers();
    const response = await followList(stranger, 'noSuchToken');
    expect(response.status).toBe(404);
  });

  it('недоступный followers-список → 404', async () => {
    const { owner, stranger } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'followers' });

    const response = await followList(stranger, wishlist.shareToken);
    expect(response.status).toBe(404);
  });

  it('подписка идемпотентна: 200 {isFollowing:true} и одна запись', async () => {
    const { owner, stranger } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });

    const first = await followList(stranger, wishlist.shareToken);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ isFollowing: true });

    const second = await followList(stranger, wishlist.shareToken);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ isFollowing: true });

    const count = getDb()
      .prepare('SELECT COUNT(*) AS count FROM wishlist_follows WHERE wishlist_id = ?')
      .get(wishlist.id) as { count: number };
    expect(count.count).toBe(1);

    // В гостевой странице подписка видна смотрящему.
    const page = await publicWishlist(wishlist.shareToken, stranger);
    expect(page.status).toBe(200);
    expect(page.body.listFollow).toEqual({ isFollowing: true, canFollow: true });
  });
});

describe('DELETE /api/w/:shareToken/follow — отписка от вишлиста', () => {
  it('гость → 401', async () => {
    const { owner } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });

    const response = await request(app).delete(`/api/w/${wishlist.shareToken}/follow`);
    expect(response.status).toBe(401);
  });

  it('отписка идемпотентна: 200 {isFollowing:false}', async () => {
    const { owner, stranger } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });
    await followList(stranger, wishlist.shareToken);

    const first = await unfollowList(stranger, wishlist.shareToken);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ isFollowing: false });

    const second = await unfollowList(stranger, wishlist.shareToken);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ isFollowing: false });

    const page = await publicWishlist(wishlist.shareToken, stranger);
    expect(page.body.listFollow).toEqual({ isFollowing: false, canFollow: true });
  });

  it('несуществующий токен → 404', async () => {
    const { stranger } = await makeUsers();
    const response = await unfollowList(stranger, 'noSuchToken');
    expect(response.status).toBe(404);
  });

  it('позволяет отписаться, когда доступ к списку уже пропал', async () => {
    const { owner, stranger } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { title: 'Для своих', visibility: 'followers' });

    await followProfile(stranger, owner);
    expect((await followList(stranger, wishlist.shareToken)).status).toBe(200);

    // Отписались от профиля — followers-список больше не открывается...
    const unfollowProfile = await request(app)
      .delete(`/api/users/${owner.user.username}/follow`)
      .set(authHeaders(stranger, true));
    expect(unfollowProfile.status).toBe(200);
    expect((await publicWishlist(wishlist.shareToken, stranger)).status).toBe(404);

    // ...но подписку на сам список по-прежнему можно убрать по токену.
    const response = await unfollowList(stranger, wishlist.shareToken);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ isFollowing: false });
    expect((await publicWishlist(wishlist.shareToken, owner)).status).toBe(200);
    const count = getDb()
      .prepare('SELECT COUNT(*) AS count FROM wishlist_follows WHERE wishlist_id = ?')
      .get(wishlist.id) as { count: number };
    expect(count.count).toBe(0);
  });
});

describe('GET /api/w/:shareToken — listFollow', () => {
  it('гость: оба false; владелец: оба false', async () => {
    const { owner } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });

    const guest = await publicWishlist(wishlist.shareToken);
    expect(guest.status).toBe(200);
    expect(guest.body.listFollow).toEqual({ isFollowing: false, canFollow: false });

    const ownerView = await publicWishlist(wishlist.shareToken, owner);
    expect(ownerView.body.listFollow).toEqual({ isFollowing: false, canFollow: false });
  });

  it('авторизованный не-владелец: canFollow = true, isFollowing по таблице', async () => {
    const { owner, stranger } = await makeUsers();
    const wishlist = await createWishlist(app, owner, { visibility: 'public' });

    const before = await publicWishlist(wishlist.shareToken, stranger);
    expect(before.body.listFollow).toEqual({ isFollowing: false, canFollow: true });

    await followList(stranger, wishlist.shareToken);
    const after = await publicWishlist(wishlist.shareToken, stranger);
    expect(after.body.listFollow).toEqual({ isFollowing: true, canFollow: true });
  });
});

describe('GET /api/me/wishlist-follows — подписки на списки', () => {
  it('гость → 401, у пользователя без подписок пусто', async () => {
    expect((await listFollows(null)).status).toBe(401);

    const { stranger } = await makeUsers();
    const response = await listFollows(stranger);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ wishlists: [], total: 0 });
  });

  it('возвращает список с владельцем, giftCount и followedAt, свежие сверху', async () => {
    const { owner, stranger } = await makeUsers();
    const listA = await createWishlist(app, owner, { title: 'Первый', visibility: 'public' });
    const listB = await createWishlist(app, owner, { title: 'Второй', visibility: 'link' });
    await createGift(app, owner, listA.id, { title: 'Подарок 1' });
    await createGift(app, owner, listA.id, { title: 'Подарок 2' });

    await followList(stranger, listA.shareToken);
    // Подписка на B — позже, поэтому должна быть выше.
    await followList(stranger, listB.shareToken);
    // Одинаковые created_at в пределах миллисекунды сделали бы порядок случайным —
    // разводим подписки по времени явно.
    getDb()
      .prepare('UPDATE wishlist_follows SET created_at = ? WHERE wishlist_id = ?')
      .run('2026-01-01T00:00:00.000Z', listA.id);
    getDb()
      .prepare('UPDATE wishlist_follows SET created_at = ? WHERE wishlist_id = ?')
      .run('2026-02-01T00:00:00.000Z', listB.id);

    const response = await listFollows(stranger);
    expect(response.status).toBe(200);
    expect(response.body.total).toBe(2);

    const wishlists = response.body.wishlists as Array<Record<string, unknown>>;
    expect(wishlists.map((item) => item.title)).toEqual(['Второй', 'Первый']);

    const first = wishlists[0] as {
      id: string;
      title: string;
      shareToken: string;
      visibility: string;
      giftCount: number;
      followedAt: string;
      owner: { username: string; displayName: string; avatarPath: string | null };
    };
    expect(first.id).toBe(listB.id);
    expect(first.shareToken).toBe(listB.shareToken);
    expect(first.visibility).toBe('link');
    expect(first.owner.username).toBe(owner.user.username);
    expect(first.owner.displayName).toBe(owner.user.displayName);
    expect(first.owner.avatarPath).toBeNull();
    expect(first.followedAt).toBe('2026-02-01T00:00:00.000Z');

    const second = wishlists[1] as { giftCount: number; followedAt: string };
    expect(second.giftCount).toBe(2);
    expect(second.followedAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('link-список не виден профильному подписчику в профиле, но виден в подписках на списки', async () => {
    const { owner, stranger } = await makeUsers();
    const linkList = await createWishlist(app, owner, { title: 'По ссылке', visibility: 'link' });
    await followProfile(stranger, owner);
    await followList(stranger, linkList.shareToken);

    const profile = await request(app)
      .get(`/api/users/${owner.user.username}`)
      .set(authHeaders(stranger));
    expect(profile.status).toBe(200);
    expect((profile.body.wishlists as WishlistBody[]).map((item) => item.id)).not.toContain(
      linkList.id,
    );

    const follows = await listFollows(stranger);
    expect((follows.body.wishlists as WishlistBody[]).map((item) => item.id)).toContain(linkList.id);
  });
});

describe('миграция 011 (подписки на вишлисты и activity_at)', () => {
  it('применена к живой схеме: таблица, индекс, колонка', () => {
    expect(appliedMigrationNames(getDb())).toContain('011_wishlist_follows_activity.sql');

    const table = getDb()
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wishlist_follows'")
      .get();
    expect(table).toBeDefined();

    const index = getDb()
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'wishlist_follows_wishlist_id_idx'",
      )
      .get();
    expect(index).toBeDefined();

    const columns = (
      getDb().prepare('PRAGMA table_info(wishlists)').all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(columns).toContain('activity_at');
  });

  it('заполняет activity_at значением updated_at у существующих списков', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    const migrations = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith('.sql') && name < '011')
      .sort();
    for (const name of migrations) {
      db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8'));
    }

    const timestamp = '2026-03-01T00:00:00.000Z';
    db.prepare(
      "INSERT INTO users (id, email, username, display_name, created_at, updated_at) VALUES ('u1', 'u1@example.com', 'u1user', 'U1', ?, ?)",
    ).run(timestamp, timestamp);
    db.prepare(
      "INSERT INTO wishlists (id, owner_id, title, share_token, created_at, updated_at) VALUES ('w1', 'u1', 'Список', 'token-1', ?, ?)",
    ).run(timestamp, '2026-03-02T10:00:00.000Z');

    db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '011_wishlist_follows_activity.sql'), 'utf8'));

    expect(db.prepare('SELECT activity_at FROM wishlists WHERE id = ?').get('w1')).toEqual({
      activity_at: '2026-03-02T10:00:00.000Z',
    });
    // Подписка на список: UNIQUE не даёт дублей, каскад удаляет подписки.
    const insertFollow = db.prepare(
      'INSERT INTO wishlist_follows (id, follower_id, wishlist_id, created_at) VALUES (?, ?, ?, ?)',
    );
    insertFollow.run('wf1', 'u1', 'w1', timestamp);
    expect(() => insertFollow.run('wf2', 'u1', 'w1', timestamp)).toThrow(/UNIQUE constraint failed/);
    db.close();
  });

  it('touchWishlistActivity обновляет activity_at при изменении подарков и категорий', async () => {
    const { owner } = await makeUsers();
    const wishlist = await createWishlist(app, owner);
    getDb()
      .prepare('UPDATE wishlists SET activity_at = ? WHERE id = ?')
      .run('2026-01-01T00:00:00.000Z', wishlist.id);

    await createGift(app, owner, wishlist.id, { title: 'Подарок' });
    const afterGift = getDb()
      .prepare('SELECT activity_at, created_at FROM wishlists WHERE id = ?')
      .get(wishlist.id) as { activity_at: string; created_at: string };
    expect(afterGift.activity_at > '2026-01-01T00:00:00.000Z').toBe(true);

    getDb()
      .prepare('UPDATE wishlists SET activity_at = ? WHERE id = ?')
      .run('2026-01-01T00:00:00.000Z', wishlist.id);
    await createCategory(app, owner, wishlist.id, 'Книги');
    const afterCategory = getDb()
      .prepare('SELECT activity_at FROM wishlists WHERE id = ?')
      .get(wishlist.id) as { activity_at: string };
    expect(afterCategory.activity_at > '2026-01-01T00:00:00.000Z').toBe(true);
    expect(afterGift.created_at <= afterCategory.activity_at).toBe(true);
  });
});
