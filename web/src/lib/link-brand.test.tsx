import { describe, expect, it } from 'vitest';
import { detectLinkBrand, parseLinkHost } from './link-brand';

describe('фирменные цвета кнопок-ссылок', () => {
 it('aliexpress.ru — красная кнопка с белой монограммой', () => {
 expect(detectLinkBrand('aliexpress.ru')).toEqual({
 id: 'aliexpress',
 label: 'ALI',
 background: '#E62E04',
 textColor: '#FFFFFF',
 });
 });

 it('randewoo.ru — лавандовая кнопка с тёмным текстом', () => {
 expect(detectLinkBrand('randewoo.ru')).toEqual({
 id: 'randewoo',
 label: 'R',
 background: '#B8A6E3',
 textColor: '#1F1F1F',
 });
 });

 it('market.yandex.ru — жёлто-оранжевая кнопка с тёмным текстом', () => {
 expect(detectLinkBrand('market.yandex.ru')).toEqual({
 id: 'yandex-market',
 label: 'Я',
 background: '#FFB000',
 textColor: '#1F1F1F',
 });
 });

 it('распознаёт поддомены www. и m.', () => {
 expect(detectLinkBrand(parseLinkHost('https://www.randewoo.ru/item') ?? '')?.id).toBe(
 'randewoo',
 );
 expect(
 detectLinkBrand(parseLinkHost('https://m.market.yandex.ru/product/1') ?? '')?.id,
 ).toBe('yandex-market');
 expect(detectLinkBrand('www.aliexpress.ru')?.id).toBe('aliexpress');
 expect(detectLinkBrand('m.aliexpress.ru')?.id).toBe('aliexpress');
 });

 it('неизвестный домен — нейтральная кнопка (null)', () => {
 expect(detectLinkBrand('shop.example')).toBeNull();
 });
});
