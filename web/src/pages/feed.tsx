import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { apiGet, ApiError } from '../lib/api';
import type { FeedItem, FeedResponse, FeedUser } from '../lib/types';
import { formatBirthday, formatDate, pluralRu } from '../lib/format';
import { EmptyState, ErrorBlock, LoadingBlock } from '../components/states';
import { UserAvatar } from '../components/user-avatar';

/** Карточка ленты: тонкая чёрная рамка, как у остальных поверхностей сайта. */
const feedCard =
 'rounded-2xl border border-ink bg-card transition-transform hover:-translate-y-0.5';

interface WishlistFeedCardProps {
 dataFeedType: 'wishlist' | 'wishlist_updated';
 caption: string;
 icon: string;
 iconClassName: string;
 shareToken: string;
 owner: FeedUser;
 title: string;
 at: string;
}

/** Карточка вишлиста подписки: новый список или обновление существующего. */
function WishlistFeedCard({
 dataFeedType,
 caption,
 icon,
 iconClassName,
 shareToken,
 owner,
 title,
 at,
}: WishlistFeedCardProps) {
 return (
 <li>
 <Link
 to={`/w/${shareToken}`}
 data-feed-type={dataFeedType}
 className={`flex items-start gap-3 p-3.5 sm:p-4 ${feedCard} hover:border-accent`}
 >
 <UserAvatar
 name={owner.displayName}
 username={owner.username}
 avatarPath={owner.avatarPath}
 size="md"
 />
 <div className="min-w-0 flex-1">
 <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
 {caption}
 </p>
 <p className="mt-0.5 text-xs text-muted">
 {owner.displayName} · @{owner.username}
 </p>
 <p className="mt-1 truncate text-base font-semibold text-ink">{title}</p>
 <p className="mt-1 text-xs text-muted">{formatDate(at.slice(0, 10))}</p>
 </div>
 <span
 aria-hidden="true"
 className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-ink text-lg ${iconClassName}`}
 >
 {icon}
 </span>
 </Link>
 </li>
 );
}

function birthdayCaption(item: Extract<FeedItem, { type: 'birthday' }>): string {
 const [monthPart, dayPart] = item.date.split('-');
 const month = Number(monthPart);
 const day = Number(dayPart);
 const date = formatBirthday(Number.isNaN(month) ? null : month, Number.isNaN(day) ? null : day);
 const dayWord = pluralRu(item.inDays, 'день', 'дня', 'дней');

 if (item.inDays === 0) {
 return `${date || item.date} — сегодня`;
 }
 if (item.inDays === 1) {
 return `${date || item.date} — завтра`;
 }
 return `${date || item.date} — через ${item.inDays} ${dayWord}`;
}

/** /app/feed — списки подписок и их ближайшие дни рождения. */
export default function FeedPage() {
 const query = useQuery<FeedResponse, ApiError>({
 queryKey: ['feed'],
 queryFn: () => apiGet<FeedResponse>('/me/feed'),
 });

 const items = query.data?.items ?? [];

 return (
 <div className="mx-auto w-full max-w-5xl px-4 pt-4 md:px-6 md:pt-6">
 <h1 className="text-3xl font-semibold text-ink">Лента</h1>
 <p className="mt-1 text-sm text-muted">
 Новые и обновлённые вишлисты подписок и их дни рождения.
 </p>

 <div className="mt-5">
 {query.isPending ? (
 <LoadingBlock rows={3} />
 ) : query.isError ? (
 <ErrorBlock
 message={query.error.message}
 onRetry={() => {
 void query.refetch();
 }}
 />
 ) : items.length === 0 ? (
 <EmptyState
 title="Пока пусто"
 description="Подпишитесь на кого-нибудь — здесь появятся их вишлисты и дни рождения."
 />
 ) : (
 <ul className="space-y-3">
 {items.map((item, index) => {
 if (item.type === 'wishlist') {
 return (
 <WishlistFeedCard
 key={`wishlist-${item.wishlist.id}-${index}`}
 dataFeedType="wishlist"
 caption="Новый список"
 icon="🎁"
 iconClassName="bg-butter-soft"
 shareToken={item.wishlist.shareToken}
 owner={item.wishlist.owner}
 title={item.wishlist.title}
 at={item.at}
 />
 );
 }
 if (item.type === 'wishlist_updated') {
 return (
 <WishlistFeedCard
 key={`wishlist-updated-${item.wishlist.id}-${index}`}
 dataFeedType="wishlist_updated"
 caption="Обновлён список"
 icon="✏️"
 iconClassName="bg-lavender-soft"
 shareToken={item.wishlist.shareToken}
 owner={item.wishlist.owner}
 title={item.wishlist.title}
 at={item.at}
 />
 );
 }
 return (
 <li
 key={`birthday-${item.user.username}-${index}`}
 data-feed-type="birthday"
 className={`flex items-start gap-3 p-3.5 sm:p-4 ${feedCard}`}
 >
 <UserAvatar
 name={item.user.displayName}
 username={item.user.username}
 avatarPath={item.user.avatarPath}
 size="md"
 />
 <div className="min-w-0 flex-1">
 <p className="text-[11px] font-semibold uppercase tracking-wide text-muted">
 Праздник
 </p>
 <Link
 to={`/u/${item.user.username}`}
 className="mt-0.5 block truncate font-semibold text-ink underline-offset-2 hover:underline"
 >
 {item.user.displayName}
 </Link>
 <p className="mt-0.5 text-sm text-muted">{birthdayCaption(item)}</p>
 </div>
 <span
 aria-hidden="true"
 className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[8px] border border-line bg-powder-soft text-lg"
 >
 🎂
 </span>
 </li>
 );
 })}
 </ul>
 )}
 </div>
 </div>
 );
}
