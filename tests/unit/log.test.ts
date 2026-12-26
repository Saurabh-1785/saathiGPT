import { describe, expect, it } from 'vitest';
import { createLogger, maskText } from '../../src/log.ts';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const logger = createLogger({ write: (s: string) => void lines.push(JSON.parse(s)) });
  return { lines, logger };
}

describe('maskText', () => {
  it('removes phones, emails and 5 to 7 digit numbers', () => {
    const out = maskText('call 9876543210 or +91 98765 43210, mail a.b@x.com, pin 560034, id 12345');
    expect(out).not.toMatch(/9876543210|98765 43210|a\.b@x\.com|560034|12345/);
  });

  it('removes them in Hindi, Tamil and full-width digits too', () => {
    for (const phone of ['९८७६५४३२१०', '௯௮௭௬௫௪௩௨௧௦', '９８７６５４３２１０']) expect(maskText(`call ${phone}`)).toBe('call [PHONE]');
    expect(maskText('पिन ५६००३४')).toBe('पिन [NUM]');
  });

  it('keeps short numbers', () => {
    expect(maskText('HTTP 503 after 3 tries')).toBe('HTTP 503 after 3 tries');
  });
});

describe('logger', () => {
  it('writes only the allowed fields', () => {
    const { lines, logger } = capture();
    logger.info('request', {
      route: '/c/:token',
      status: 200,
      awb: 'DLV1234567890',
      // A careless caller passes data it should not:
      ...({ phone: '9876543210', name: 'Ravi Kumar', body: { text: 'hi' } } as object),
    });
    const line = lines[0]!;
    expect(line.event).toBe('request');
    expect(line.route).toBe('/c/:token');
    expect(line.awb).toBe('DLV1234567890');
    expect(line).not.toHaveProperty('phone');
    expect(line).not.toHaveProperty('name');
    expect(line).not.toHaveProperty('body');
  });

  it('masks error text but not the AWB field', () => {
    const { lines, logger } = capture();
    logger.error('tms_failed', { awb: 'DLV1234567890', error: new Error('bad phone 9876543210 at 560034') });
    const line = lines[0]!;
    expect(line.awb).toBe('DLV1234567890');
    expect(JSON.stringify(line)).not.toMatch(/9876543210|560034/);
  });
});
