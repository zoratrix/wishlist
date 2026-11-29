import { getDb } from '../../db/index.ts';
import { AppError } from '../../errors.ts';
import { newId } from '../../lib/crypto.ts';
import { isUniqueConstraintError } from '../../lib/db-errors.ts';
import { toFollowedWishlistDTO } from '../../lib/dto.ts';
import type { FollowedWishlistDTO, WishlistFollowViewDTO } from '../../lib/dto.ts';
import type { FollowedWishlistRow, WishlistRow } from '../../lib/rows.ts';

const CANNOT_FOLLOW_OWN_LIST_MESSAGE = 'Нельзя подписаться на свой вишлист.';

/** Подписан ли пользователь на вишлист (не на профиль владельца). */
export function isFollowingWishlist(followerId: string, wishlistId: string): boolean {
  return (
    getDb()
      .prepare('SELECT 1 AS found FROM wishlist_follows WHERE follower_id = ? AND wishlist_id = ?')
      .get(followerId, wishlistId) !== undefined
  );
}

/**
 * Подписка на вишлист идемпотентна: повторный POST дубль не создаёт.
 * На свой список подписаться нельзя (400) — владельцу он и так «свой».
 */
export function followWishlist(wishlist: WishlistRow, followerId: string): void {
  if (wishlist.owner_id === followerId) {
    throw new AppError(400, 'CANNOT_FOLLOW_OWN_LIST', CANNOT_FOLLOW_OWN_LIST_MESSAGE);
  }
  try {
    getDb()
      .prepare(
        'INSERT INTO wishlist_follows (id, follower_id, wishlist_id, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(newId(), followerId, wishlist.id, new Date().toISOString());
  } catch (error) {
    // Уже подписан — это не ошибка, просто ничего не меняем.
    if (isUniqueConstraintError(error)) return;
    throw error;
  }
}

/** Отписка идемпотентна: даже если доступа к списку уже нет, подписку убираем. */
export function unfollowWishlist(wishlistId: string, followerId: string): void {
  getDb()
    .prepare('DELETE FROM wishlist_follows WHERE follower_id = ? AND wishlist_id = ?')
    .run(followerId, wishlistId);
}

/** Подписки на вишлисты, свежие сверху. */
export function listWishlistFollows(followerId: string): FollowedWishlistDTO[] {
  const rows = getDb()
    .prepare(
      `SELECT w.*,
              (SELECT COUNT(*) FROM gifts g WHERE g.wishlist_id = w.id) AS gift_count,
              wf.created_at AS followed_at,
              u.username, u.display_name, u.avatar_path
         FROM wishlist_follows wf
         JOIN wishlists w ON w.id = wf.wishlist_id
         JOIN users u ON u.id = w.owner_id
        WHERE wf.follower_id = ?
        ORDER BY wf.created_at DESC, wf.id`,
    )
    .all(followerId) as FollowedWishlistRow[];
  return rows.map(toFollowedWishlistDTO);
}

/**
 * Отношение смотрящего к списку для гостевой страницы вишлиста:
 * гость не может подписаться, владельцу это не нужно, остальным — можно.
 */
export function getWishlistFollowView(
  wishlist: WishlistRow,
  viewerId: string | null,
): WishlistFollowViewDTO {
  if (viewerId === null) return { isFollowing: false, canFollow: false };
  if (wishlist.owner_id === viewerId) return { isFollowing: false, canFollow: false };
  return {
    isFollowing: isFollowingWishlist(viewerId, wishlist.id),
    canFollow: true,
  };
}
