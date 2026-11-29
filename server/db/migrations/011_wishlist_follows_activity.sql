-- 011_wishlist_follows_activity.sql
-- Подписка на конкретный вишлист (не только на профиль владельца) и
-- activity_at — «когда в последний раз менялось содержимое списка».
-- activity_at нужен ленте: по нему показывается событие «вишлист обновлён».
-- Бронирования activity_at не трогают (это чужая активность, не изменения списка).

CREATE TABLE wishlist_follows (
  id          TEXT    PRIMARY KEY NOT NULL,
  follower_id TEXT    NOT NULL REFERENCES users(id)     ON DELETE CASCADE,
  wishlist_id TEXT    NOT NULL REFERENCES wishlists(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL,
  UNIQUE (follower_id, wishlist_id)
);

-- Обратная выборка «кто подписан на список» и каскад при удалении вишлиста.
CREATE INDEX wishlist_follows_wishlist_id_idx ON wishlist_follows(wishlist_id);

ALTER TABLE wishlists ADD COLUMN activity_at TEXT;

-- Заполняем существующие списки: до появления новой логики «последнее
-- изменение содержимого» — это updated_at.
UPDATE wishlists SET activity_at = updated_at WHERE activity_at IS NULL;
