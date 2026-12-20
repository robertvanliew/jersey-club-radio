import { describe, expect, it } from 'vitest';
import { placeFromTimeZone } from '../../../supabase/functions/make-server-715f71b9/timezones';

describe('rough location from the time zone', () => {
  it('places common zones and old names', () => {
    expect(placeFromTimeZone('America/New_York')).toEqual({ lat: 40.71, lon: -74.01, city: 'New York', countryCode: 'US' });
    expect(placeFromTimeZone('US/Eastern')?.city).toBe('New York');
    expect(placeFromTimeZone('Europe/London')?.countryCode).toBe('GB');
    expect(placeFromTimeZone('Asia/Calcutta')?.city).toBe('Kolkata');
  });
  it('ignores anything else', () => {
    for (const bad of ['', 'Mars/Olympus', 'x'.repeat(100), 42, null, '__proto__', 'constructor']) expect(placeFromTimeZone(bad)).toBeNull();
  });
});
