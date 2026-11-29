import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import {
 GUEST_VIEWER,
 makeGift,
 makePublicWishlist,
 mockApi,
 mockEditorGifts,
 renderApp,
 stubWideScreen,
} from '../test/helpers';

const LONG_DESCRIPTION =
 'Очень длинное описание подарка, которое не помещается в карточку целиком. '.repeat(6).trim();

const SCROLL_CLASS = 'overflow-y-auto';

function mockPublicPage() {
 return mockApi({
 'GET /api/w/token-1': () => ({
 body: {
 wishlist: makePublicWishlist(),
 gifts: [makeGift({ id: 'g1', title: 'Наушники', description: LONG_DESCRIPTION })],
 categories: [],
 viewer: GUEST_VIEWER,
 // Отношение подписки смотрящего — сервер отдаёт его всегда.
 listFollow: { isFollowing: false, canFollow: false },
 },
 }),
 });
}

/** Элемент с описанием, у которого включена прокрутка. */
function findDescriptionScroller(container: HTMLElement): HTMLElement {
 const scroller = Array.from(
 container.querySelectorAll<HTMLElement>(`[class*="${SCROLL_CLASS}"]`),
 ).find((element) => element.textContent?.includes(LONG_DESCRIPTION));
 expect(scroller).toBeTruthy();
 return scroller as HTMLElement;
}

function expectNoLineClamp(element: HTMLElement): void {
 expect(element.className).not.toContain('line-clamp');
}

describe('длинные описания подарков', () => {
 it('в карточках описание прокручивается, а не обрезается line-clamp', async () => {
 mockPublicPage();

 const { container } = renderApp('/w/token-1');
 await screen.findByText('Наушники');

 // На телефоне по умолчанию компактные строки — переключаем карточки.
 fireEvent.click(screen.getByRole('button', { name: 'Карточки' }));

 const scroller = findDescriptionScroller(container);
 expect(scroller.textContent).toContain(LONG_DESCRIPTION);
 expect(scroller.className).toContain('max-h-28');
 expectNoLineClamp(scroller);
 });

 it('в широкой таблице описание прокручивается внутри ячейки', async () => {
 stubWideScreen();
 mockPublicPage();

 const { container } = renderApp('/w/token-1');
 await screen.findByText('Наушники');

 const scroller = findDescriptionScroller(container);
 expect(scroller.textContent).toContain(LONG_DESCRIPTION);
 expect(scroller.className).toContain('max-h-[4.5rem]');
 expectNoLineClamp(scroller);
 });

 it('в редакторе ячейка описания прокручивается и по клику открывает textarea', async () => {
 stubWideScreen();
 mockEditorGifts([makeGift({ id: 'g1', title: 'Наушники', description: LONG_DESCRIPTION })]);

 const { container } = renderApp('/app/lists/list-1');
 await screen.findByText('Наушники');

 const scroller = container.querySelector<HTMLElement>('.max-h-24');
 expect(scroller).toBeTruthy();
 expect(scroller?.textContent).toContain(LONG_DESCRIPTION);
 expect(scroller?.className).toContain(SCROLL_CLASS);
 expectNoLineClamp(scroller as HTMLElement);

 // Клик по описанию по-прежнему включает редактирование.
 fireEvent.click(scroller as HTMLElement);
 expect(await screen.findByLabelText('Описание подарка')).toBeTruthy();
 });
});
