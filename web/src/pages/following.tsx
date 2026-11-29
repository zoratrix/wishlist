import { useState } from 'react';
import type { ReactNode } from 'react';
import { errorMessage } from '../lib/api';
import type { FollowedWishlistDTO } from '../lib/types';
import {
 useFollowing,
 useUnfollowUser,
 useUnfollowWishlist,
 useWishlistFollows,
} from '../hooks/use-social';
import { FollowListPage } from '../components/follow-list-page';
import { Button } from '../components/button';
import { ConfirmDialog } from '../components/confirm-dialog';
import { Notice } from '../components/notice';
import { EmptyState, ErrorBlock, LoadingBlock } from '../components/states';
import { WishlistCard } from '../components/wishlist-card';

type Tab = 'profiles' | 'wishlists';

/** Кнопка-вкладка со счётчиком; счётчик не попадает в доступное имя. */
function TabButton({
 active,
 count,
 onClick,
 children,
}: {
 active: boolean;
 count: number;
 onClick: () => void;
 children: ReactNode;
}) {
 return (
 <button
 type="button"
 role="tab"
 aria-selected={active}
 onClick={onClick}
 className={[
 'nb-focus inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold transition-colors',
 active ? 'bg-accent text-ink' : 'text-ink hover:bg-paper',
 ].join(' ')}
 >
 {children}
 <span
 aria-hidden="true"
 className="inline-flex min-w-6 items-center justify-center rounded-md border border-line bg-butter-soft px-1.5 text-xs font-semibold"
 >
 {count}
 </span>
 </button>
 );
}

/** «Мои подписки»: за кем и за какими вишлистами следит пользователь. */
export default function FollowingPage() {
 const [tab, setTab] = useState<Tab>('profiles');
 const profiles = useFollowing();
 const wishlistsQuery = useWishlistFollows();
 const unfollowUser = useUnfollowUser();
 const unfollowWishlist = useUnfollowWishlist();
 const [confirmingWishlist, setConfirmingWishlist] = useState<FollowedWishlistDTO | null>(null);
 const [wishlistNotice, setWishlistNotice] = useState<{
 kind: 'success' | 'error';
 text: string;
 } | null>(null);

 const profilesTotal = profiles.data?.total ?? 0;
 const wishlistsTotal = wishlistsQuery.data?.total ?? 0;
 const followedWishlists = wishlistsQuery.data?.wishlists ?? [];
 const isProfiles = tab === 'profiles';

 // Вкладки со счётчиками профилей и вишлистов.
 const tabs = (
 <div
 role="tablist"
 aria-label="Мои подписки"
 className="inline-flex flex-wrap items-center gap-1 rounded-full border border-ink bg-card p-1"
 >
 <TabButton active={isProfiles} count={profilesTotal} onClick={() => setTab('profiles')}>
 Профили
 </TabButton>
 <TabButton active={!isProfiles} count={wishlistsTotal} onClick={() => setTab('wishlists')}>
 Вишлисты
 </TabButton>
 </div>
 );

 async function handleUnfollowWishlist() {
 const wishlist = confirmingWishlist;
 if (!wishlist) {
 return;
 }
 try {
 await unfollowWishlist.mutateAsync(wishlist.shareToken);
 setWishlistNotice({ kind: 'success', text: `Готово: «${wishlist.title}».` });
 } catch (error) {
 setWishlistNotice({ kind: 'error', text: errorMessage(error) });
 } finally {
 setConfirmingWishlist(null);
 }
 }

 const wishlistsPane = (
 <div>
 {wishlistNotice ? (
 <div className="mb-4">
 <Notice kind={wishlistNotice.kind} onClose={() => setWishlistNotice(null)}>
 {wishlistNotice.text}
 </Notice>
 </div>
 ) : null}
 {wishlistsQuery.isPending ? (
 <LoadingBlock rows={3} />
 ) : wishlistsQuery.isError ? (
 <ErrorBlock
 message={wishlistsQuery.error.message}
 onRetry={() => {
 void wishlistsQuery.refetch();
 }}
 />
 ) : followedWishlists.length === 0 ? (
 <EmptyState
 title="Пока нет подписок на вишлисты"
 description="Откройте вишлист по ссылке и нажмите «Следить за списком»."
 />
 ) : (
 <ul className="grid gap-4 sm:grid-cols-2">
 {followedWishlists.map((wishlist) => (
 <li key={wishlist.id}>
 <WishlistCard
 wishlist={wishlist}
 href={`/w/${wishlist.shareToken}`}
 action={
 <Button variant="secondary" size="sm" onClick={() => setConfirmingWishlist(wishlist)}>
 Отписаться
 </Button>
 }
 />
 </li>
 ))}
 </ul>
 )}
 </div>
 );

 return (
 <>
 <FollowListPage
 title="Мои подписки"
 description={
 isProfiles
 ? 'Профили, за которыми вы следите. Отсюда можно отписаться.'
 : 'Вишлисты, за которыми вы следите. Отсюда можно отписаться от списка.'
 }
 emptyTitle="Пока нет подписок"
 emptyDescription="Откройте публичный профиль и нажмите «Подписаться»."
 actionLabel="Отписаться"
 confirmTitle="Отписаться?"
 confirmMessage={(user) => `Перестать следить за «${user.displayName}»?`}
 users={isProfiles ? (profiles.data?.users ?? []) : []}
 total={isProfiles ? profilesTotal : wishlistsTotal}
 isLoading={isProfiles && profiles.isPending}
 errorText={isProfiles && profiles.isError ? profiles.error.message : null}
 onRetry={() => {
 if (isProfiles) {
 void profiles.refetch();
 } else {
 void wishlistsQuery.refetch();
 }
 }}
 isActionPending={unfollowUser.isPending}
 onAction={async (user) => {
 await unfollowUser.mutateAsync(user.username);
 }}
 tabs={tabs}
 >
 {isProfiles ? undefined : wishlistsPane}
 </FollowListPage>

 <ConfirmDialog
 open={confirmingWishlist !== null}
 title="Отписаться от вишлиста?"
 message={
 confirmingWishlist === null
 ? ''
 : `Перестать следить за списком «${confirmingWishlist.title}»?`
 }
 confirmLabel="Отписаться"
 pending={unfollowWishlist.isPending}
 onCancel={() => setConfirmingWishlist(null)}
 onConfirm={() => void handleUnfollowWishlist()}
 />
 </>
 );
}
