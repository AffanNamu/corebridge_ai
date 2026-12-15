// ARO Video product scenes (_shared/video/scenes.ts): checked storyboards, safe HTML in every shape, timed sound.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { fixStoryboard, isScene, pickLook } from '../_shared/video/storyboard.ts';
import { composeVideo, soundCues } from '../_shared/video/compose.ts';
import { luminance, odometer, onColor, seedOf } from '../_shared/video/scenes.ts';

const brief = 'Make a 12-second ad for Kora, my online store. We sell Lens Kit, a pack of photo presets, for $49. Website kora.shop';
const draft = (extra: Record<string, unknown> = {}) => ({
  title: 'Sell what you make', look: 'studio', type: 'grotesk', brand: { name: 'Kora', site: 'kora.shop' },
  beats: [
    { kind: 'product', text: 'Sell what you make.', name: 'Lens Kit', tag: 'Photo presets', items: ['Brushes', 'Fonts', 'Extra'], seconds: 2.8 },
    { kind: 'checkout', name: 'Lens Kit', tag: 'Photo presets', price: '$49', action: 'Buy now', seconds: 3.2 },
    { kind: 'success', text: 'Order placed', seconds: 9 },
    { kind: 'receipt', text: 'Get paid.', name: 'Lens Kit', price: '$49', seconds: 3.6 },
    { kind: 'end', text: 'Kora', seconds: 2 },
  ],
  ...extra,
}) as any;

Deno.test('scenes: a product storyboard keeps its scenes, labels and timing', () => {
  const { storyboard: s, notes } = fixStoryboard(draft(), { seconds: 12, aspect: '16:9', brief });
  assertEquals(s.beats.map((b) => b.kind), ['product', 'checkout', 'success', 'receipt', 'end'], 'opens on the product, no title added');
  assertEquals(s.brand, { name: 'Kora', site: 'kora.shop' });
  const [product, checkout, success, receipt] = s.beats;
  assertEquals(product.items, ['Brushes', 'Fonts']);
  assertEquals(checkout.text, 'Lens Kit', 'a checkout without text takes the product name');
  assertEquals([checkout.price, checkout.action], ['$49', 'Buy now']);
  assertEquals(receipt.action, 'Paid', 'the stamp has a default');
  assert(success.seconds <= 1.6, 'a burst stays short');
  assert(checkout.seconds >= 3.2 && receipt.seconds >= 3.4, 'room for the motion');
  assertEquals(notes, []);
  assert(isScene('receipt') && !isScene('end'));
});

Deno.test('scenes: prices, brand names and websites come only from the request', () => {
  const made = draft({ brand: { name: 'Shopiq', site: 'shopiq.com' } });
  made.beats[1].price = '$99';
  made.beats[3].price = 'cheap';
  const { storyboard: s, notes } = fixStoryboard(made, { seconds: 12, aspect: '16:9', brief });
  assertEquals(s.beats[1].price, undefined);
  assertEquals(s.beats[3].price, undefined);
  assertEquals(s.brand, undefined);
  assert(notes.includes('Left out a price that was not in your request.'));
  assert(notes.includes('Left out a brand name that was not in your request.'));
  const site = fixStoryboard(draft({ brand: { name: 'Kora', site: 'kora-deals.com' } }), { aspect: '16:9', brief });
  assertEquals(site.storyboard.brand, { name: 'Kora' });
  assert(site.notes.includes('Left out a website that was not in your request.'));
});

Deno.test('scenes: every shape renders every scene, with escaped text and no beat counter', () => {
  for (const aspect of ['16:9', '9:16', '1:1'] as const) {
    const made = draft();
    made.beats[0].name = '<img src=x onerror=alert(1)>';
    const html = composeVideo(fixStoryboard(made, { seconds: 12, aspect }).storyboard);
    for (const cls of ['class="fan"', 'class="ck"', 'class="okmark"', 'class="paper"', 'class="stamp"', 'class="coin"', 'br-name']) assertStringIncludes(html, cls);
    assert(!html.includes('<img src=x'), 'names are escaped');
    assert(!html.includes('class="count'), 'product scenes have no counter');
    assertStringIncludes(html, 'kora.shop');
    assertEquals((html.match(/style="background:#ec400e"/g) ?? []).length, 2, 'the burst and the brand end fill the frame');
  }
});

Deno.test('scenes: the brand end does not show the website twice', () => {
  const made = draft();
  made.beats[4].sub = 'Kora.shop ';
  const html = composeVideo(fixStoryboard(made, { aspect: '16:9', brief }).storyboard);
  assertEquals((html.match(/>kora\.shop</gi) ?? []).length, 1);
  made.beats[4].sub = 'Free delivery';
  assertStringIncludes(composeVideo(fixStoryboard(made, { aspect: '16:9', brief }).storyboard), 'br-sub');
});

Deno.test('scenes: without a brand the end scene is the usual one', () => {
  const html = composeVideo(fixStoryboard(draft({ brand: undefined }), { aspect: '16:9', brief }).storyboard);
  assert(!html.includes('class="display br-name"'));
  assertStringIncludes(html, 'class="display end"');
});

Deno.test('scenes: sound follows the motion', () => {
  const s = fixStoryboard(draft(), { seconds: 12, aspect: '16:9', brief }).storyboard;
  const cues = soundCues(s);
  const starts: number[] = [];
  s.beats.reduce((t, b) => (starts.push(t), t + b.seconds), 0);
  const at = (kind: string, t: number) => cues.some((c) => c.kind === kind && Math.abs(c.at - t) < 0.02);
  assert(at('tick', starts[1] + 1.95), 'the click');
  assert(at('stamp', starts[3] + 1.5), 'the stamp');
  assert(at('hit', starts[4] + 0.1), 'the brand');
});

Deno.test('scenes: helpers', () => {
  assertEquals(onColor('#ec400e'), '#ffffff');
  assertEquals(onColor('#c5f060'), '#141414');
  assert(luminance('#ffffff') > 0.99 && luminance('#000000') < 0.01);
  assertEquals(seedOf('Lens Kit'), seedOf('Lens Kit'));
  const od = odometer('₦2,500', 0.5);
  assertEquals((od.match(/class="od"/g) ?? []).length, 4);
  assertStringIncludes(od, '<span class="odc">₦</span>');
  assertStringIncludes(od, '--to:-42em', 'the first of four digits spins four times and lands on 2');
  assertEquals(pickLook('an ad for my online store'), 'studio');
});
