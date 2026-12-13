import type { PoliteClient } from './http';

export const FX_URL = 'https://api.frankfurter.dev/v1/latest?base=KRW&symbols=AUD';

export function parseFx(json: string): { KRW_AUD: number; at: string } {
  const j = JSON.parse(json);
  const rate = Number(j?.rates?.AUD);
  if (!(rate > 0)) throw new Error('frankfurter: no AUD rate in response');
  return { KRW_AUD: rate, at: new Date(`${j.date}T00:00:00Z`).toISOString() };
}
export const scrapeFx = async (client: PoliteClient) => parseFx(await client.get(FX_URL, 'application/json'));
