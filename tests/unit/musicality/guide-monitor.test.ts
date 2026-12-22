import { describe, expect, it, vi, type Mock, type MockedObject } from 'vitest';
import { createGuideMonitor, type GuideMonitor } from '$lib/musicality/guide-monitor';

/** What `fixture` returns: the stub audio context, the guide monitor built on it, and the band and sax gain params as mocks. */
interface GuideMonitorFixture {
 context: { currentTime: number; createGain: () => { connect: Mock; disconnect: Mock; gain: { cancelScheduledValues: Mock; setTargetAtTime: Mock } } };
 monitor: GuideMonitor;
 band: MockedObject<AudioParam>;
 sax: MockedObject<AudioParam>;
}

/** A guide monitor over a stub audio context whose gain nodes record their scheduling calls, returned with the band and sax gain mocks for these tests' assertions. */
function fixture(): GuideMonitorFixture {
 const context = {
  currentTime: 0,
  createGain: () => ({
   connect: vi.fn(), disconnect: vi.fn(),
   gain: { cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn() }
  })
 };
 const monitor = createGuideMonitor(context as unknown as AudioContext);
 return { context, monitor, band: vi.mocked(monitor.band.gain), sax: vi.mocked(monitor.sax.gain) };
}

describe('S47 listening mix', () => {
 it('isolates the sax during the solo and restores band sound for the closing head', () => {
  const { monitor, band, sax } = fixture();
  monitor.select('sax', 12, 48);
  expect(band.setTargetAtTime.mock.calls.map(([gain]) => gain)).toEqual([0, 1]);
  expect(band.setTargetAtTime.mock.calls[0][1]).toBeCloseTo(12, 1);
  expect(band.setTargetAtTime.mock.calls[1][1]).toBeCloseTo(48, 1);
  expect(sax.setTargetAtTime).toHaveBeenCalledWith(1, 0, expect.any(Number));
 });
 it('switches both ways at the current audio time and cancels the previous selection', () => {
  const { context, monitor, band, sax } = fixture();
  context.currentTime = 20;
  monitor.select('sax', 12, 48);
  expect(band.setTargetAtTime).toHaveBeenCalledWith(0, 20, expect.any(Number));
  context.currentTime = 21;
  monitor.select('band', 12, 48);
  for (const gain of [band, sax]) expect(gain.cancelScheduledValues).toHaveBeenLastCalledWith(21);
  expect(band.setTargetAtTime).toHaveBeenLastCalledWith(1, 21, expect.any(Number));
  expect(sax.setTargetAtTime).toHaveBeenLastCalledWith(0, 21, expect.any(Number));
  monitor.select('mix', 12, 48);
  for (const gain of [band, sax]) expect(gain.setTargetAtTime).toHaveBeenLastCalledWith(1, 21, expect.any(Number));
  context.currentTime = 49;
  monitor.select('sax', 12, 48);
  expect(band.setTargetAtTime).toHaveBeenLastCalledWith(1, 49, expect.any(Number));
 });
});
