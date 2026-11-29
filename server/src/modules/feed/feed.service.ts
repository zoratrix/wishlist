import { getDb } from '../../db/index.ts';
import { toFeedUserDTO } from '../../lib/dto.ts';
import type {
  FeedBirthdayItemDTO,
  FeedItemDTO,
  FeedWishlistDTO,
  FeedWishlistItemDTO,
  FeedWishlistUpdatedItemDTO,
} from '../../lib/dto.ts';

const RECENT_WINDOW_MS = 60 * 24 * 60 * 60 * 1000;
const BIRTHDAY_WINDOW_DAYS = 30;
/** Общий лимит «вишлист-событий»: новые списки + обновления вместе. */
const MAX_WISHLIST_ITEMS = 20;
const MAX_BIRTHDAY_ITEMS = 10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

interface WishlistFeedRow {
  id: string;
  title: string;
  share_token: string;
  created_at: string;
  gift_count: number;
  username: string;
  display_name: string;
  avatar_path: string | null;
}

/** Строка события «вишлист обновлён»: at — последняя activity_at. */
interface WishlistUpdatedFeedRow extends WishlistFeedRow {
  activity_at: string;
}

interface BirthdayFeedRow {
  username: string;
  display_name: string;
  avatar_path: string | null;
  birth_month: number;
  birth_day: number;
}

export interface BirthdayOccurrence {
  /** Ближайшая дата рождения (локальная полночь). */
  at: Date;
  /** MM-DD фактической даты (29.02 в невисокосный год → 28.02). */
  date: string;
  inDays: number;
}

function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/**
 * Ближайший день рождения в пределах 30 дней. 29 февраля в невисокосный год
 * считается 28 февраля (по спецификации). Возвращает null, если ближайшая дата
 * дальше окна.
 */
export function nextBirthdayOccurrence(
  month: number,
  day: number,
  today: Date,
): BirthdayOccurrence | null {
  const base = startOfLocalDay(today);

  for (let yearOffset = 0; yearOffset <= 1; yearOffset += 1) {
    const candidateYear = base.getFullYear() + yearOffset;
    const candidateDay =
      month === 2 && day === 29 && !isLeapYear(candidateYear) ? 28 : day;
    const candidate = new Date(candidateYear, month - 1, candidateDay);
    if (candidate.getTime() < base.getTime()) continue;

    const inDays = daysBetween(base, candidate);
    if (inDays > BIRTHDAY_WINDOW_DAYS) return null;
    return {
      at: candidate,
      date: `${String(month).padStart(2, '0')}-${String(candidateDay).padStart(2, '0')}`,
      inDays,
    };
  }
  return null;
}

function toFeedWishlist(row: WishlistFeedRow): FeedWishlistDTO {
  return {
    id: row.id,
    title: row.title,
    shareToken: row.share_token,
    owner: toFeedUserDTO(row),
    giftCount: row.gift_count,
  };
}

/** Подарки в подзапросе: число видно в карточке события. */
const WISHLIST_COLUMNS = `w.id, w.title, w.share_token, w.created_at,
       (SELECT COUNT(*) FROM gifts g WHERE g.wishlist_id = w.id) AS gift_count,
       u.username, u.display_name, u.avatar_path`;

/**
 * Лента подписок:
 * 1) свежие вишлисты подписок (public|followers, не link) за 60 дней;
 * 2) обновления вишлистов — по одному событию на список, at = последняя
 *    activity_at. Списки из профильных подписок видны как раньше, плюс списки,
 *    на которые подписались напрямую (wishlist_follows): link-списки — только так,
 *    followers-списки — только профильным подписчикам.
 * События 1–2 идут вместе по at DESC (не больше 20), затем дни рождения.
 */
export function getFeed(viewerId: string, now: Date = new Date()): FeedItemDTO[] {
  const db = getDb();
  const since = new Date(now.getTime() - RECENT_WINDOW_MS).toISOString();

  const wishlistRows = db
    .prepare(
      `SELECT ${WISHLIST_COLUMNS}
         FROM follows f
         JOIN wishlists w ON w.owner_id = f.following_id
         JOIN users u ON u.id = f.following_id
        WHERE f.follower_id = ?
          AND w.visibility IN ('public', 'followers')
          AND w.created_at >= ?
        ORDER BY w.created_at DESC, w.id
        LIMIT ?`,
    )
    .all(viewerId, since, MAX_WISHLIST_ITEMS) as WishlistFeedRow[];

  const updatedRows = db
    .prepare(
      `SELECT ${WISHLIST_COLUMNS},
              COALESCE(w.activity_at, w.updated_at) AS activity_at
         FROM wishlists w
         JOIN users u ON u.id = w.owner_id
        WHERE COALESCE(w.activity_at, w.updated_at) >= ?
          -- Вишлист, который только создали, уже есть событием «новый список»;
          -- событие обновления для него не дублируем.
          AND COALESCE(w.activity_at, w.updated_at) <> w.created_at
          AND (
            (w.visibility = 'public' AND (
              EXISTS (SELECT 1 FROM follows f
                       WHERE f.follower_id = ? AND f.following_id = w.owner_id)
              OR EXISTS (SELECT 1 FROM wishlist_follows wf
                          WHERE wf.follower_id = ? AND wf.wishlist_id = w.id)))
            OR (w.visibility = 'followers' AND EXISTS (
              SELECT 1 FROM follows f
               WHERE f.follower_id = ? AND f.following_id = w.owner_id))
            OR (w.visibility = 'link' AND EXISTS (
              SELECT 1 FROM wishlist_follows wf
               WHERE wf.follower_id = ? AND wf.wishlist_id = w.id))
          )
        ORDER BY COALESCE(w.activity_at, w.updated_at) DESC, w.id
        LIMIT ?`,
    )
    .all(since, viewerId, viewerId, viewerId, viewerId, MAX_WISHLIST_ITEMS) as WishlistUpdatedFeedRow[];

  const newListItems: FeedWishlistItemDTO[] = wishlistRows.map((row) => ({
    type: 'wishlist',
    at: row.created_at,
    wishlist: toFeedWishlist(row),
  }));

  // Один элемент на список: activity_at хранит только последнее изменение,
  // поэтому 12 подарков за день дают одно событие «вишлист обновлён».
  const updatedItems: FeedWishlistUpdatedItemDTO[] = updatedRows.map((row) => ({
    type: 'wishlist_updated',
    at: row.activity_at,
    wishlist: toFeedWishlist(row),
  }));

  const wishlistItems = [...newListItems, ...updatedItems]
    .sort(
      (left, right) =>
        right.at.localeCompare(left.at) || left.wishlist.id.localeCompare(right.wishlist.id),
    )
    .slice(0, MAX_WISHLIST_ITEMS);

  const birthdayRows = db
    .prepare(
      `SELECT u.username, u.display_name, u.avatar_path, u.birth_month, u.birth_day
         FROM follows f
         JOIN users u ON u.id = f.following_id
        WHERE f.follower_id = ?
          AND u.birth_month IS NOT NULL
          AND u.birth_day IS NOT NULL`,
    )
    .all(viewerId) as BirthdayFeedRow[];

  const birthdays: Array<FeedBirthdayItemDTO & { sortKey: number }> = [];
  for (const row of birthdayRows) {
    const occurrence = nextBirthdayOccurrence(row.birth_month, row.birth_day, now);
    if (occurrence === null) continue;
    birthdays.push({
      type: 'birthday',
      at: occurrence.at.toISOString(),
      date: occurrence.date,
      inDays: occurrence.inDays,
      user: toFeedUserDTO(row),
      sortKey: occurrence.inDays,
    });
  }
  birthdays.sort(
    (left, right) => left.sortKey - right.sortKey || left.user.username.localeCompare(right.user.username, 'ru'),
  );

  const birthdayItems: FeedBirthdayItemDTO[] = birthdays
    .slice(0, MAX_BIRTHDAY_ITEMS)
    .map(({ sortKey: _sortKey, ...item }) => item);

  return [...wishlistItems, ...birthdayItems];
}
