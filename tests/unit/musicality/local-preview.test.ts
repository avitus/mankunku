import { afterEach, expect, it, vi, type Mock } from 'vitest';
import type { Tune } from '$lib/types/tune';
import { load } from '../../../src/routes/musicality/+page.server';
import { AMAZING_GRACE } from '../../fixtures/tunes/amazing-grace';

vi.mock('$app/env', () => ({ version: 'test' }));
afterEach(() => { vi.unstubAllEnvs(); });

const preview = { ...AMAZING_GRACE, id: 'private-waltz', source: 'imported-pdf' };
/** Run the page's server load for one address and return its preview tune, its preview option and the `setHeaders` spy. */
function request(address: string): { tune: Tune | undefined; option: { id: string; title: string } | undefined; setHeaders: Mock } {
 const setHeaders = vi.fn();
 const result = load({ url: new URL(address), setHeaders } as unknown as Parameters<typeof load>[0]);
 return { tune: result.previewTune, option: result.previewOption, setHeaders };
}

it('returns a private score only for its explicit loopback link', () => {
 vi.stubEnv('MUSICALITY_PREVIEW_TUNE', JSON.stringify(preview));
 const link = 'http://127.0.0.1:4387/musicality?tune=private-waltz';
 const response = request(link);
 expect(response.tune).toEqual(preview);
 expect(response.setHeaders).toHaveBeenCalledWith({ 'cache-control': 'private, no-store' });
 for (const suffix of ['', '?view=studio']) {
  const desk = request(link.split('?')[0] + suffix);
  expect(desk.option).toEqual({ id: preview.id, title: preview.title });
  expect(desk.tune).toBeUndefined();
  expect(desk.setHeaders).toHaveBeenCalledWith({ 'cache-control': 'private, no-store' });
 }
 expect(request(link + '-other').tune).toBeUndefined();
 expect(request(link.replace('127.0.0.1', 'public.example')).tune).toBeUndefined();
 expect(request(link.replace('127.0.0.1', 'public.example')).option).toBeUndefined();
 for (const invalid of ['{', '{}', JSON.stringify({ ...preview, sections: [] })]) {
  vi.stubEnv('MUSICALITY_PREVIEW_TUNE', invalid);
  expect(request(link).tune).toBeUndefined();
  expect(request(link).option).toBeUndefined();
 }
});
