import { indiaMonth, indiaToday } from '../supabase/functions/pg-api/dates.ts';
import { handle } from './server';

export const SAMPLE_OWNER = 'owner@sample.example';
export const SAMPLE_TENANT = 'asha@sample.example';

const send = async (method: string, path: string, body: unknown, email = SAMPLE_OWNER) => {
  const res = await handle(path, {
    method, body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'x-workos-token': email },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
};

/** A filled PG. The phone numbers start with 1, which no Indian mobile does, so none is anyone's. */
export async function fillSamplePg() {
  const month = indiaMonth();
  const today = indiaToday();
  const back = (n: number) => {
    const d = new Date(`${month}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - n);
    return d.toISOString().slice(0, 7);
  };
  await send('POST', '/signup', {
    pgName: 'Neem Tree PG (sample)', address: '12 Sample Road, Sector 5, Gurugram', managerName: 'Meera Sample',
    managerPhone: '1000000001', geyser_charge: 300, default_deposit: 5000, rent_due_rule: 'joining',
    room_types: [
      { name: 'Single', beds: 1, bedRent: 9000, wholeRent: null },
      { name: 'Double', beds: 2, bedRent: 6000, wholeRent: 11000 },
      { name: 'Triple', beds: 3, bedRent: 5000, wholeRent: null },
    ],
  });
  await send('POST', '/admin/rooms/bulk', {
    rooms: [['101', 'Single'], ['102', 'Double'], ['103', 'Double'], ['A-1', 'Double'], ['A-2', 'Triple'], ['Terrace', 'Single']]
      .map(([number, type]) => ({ number, type, floor: number.startsWith('1') ? 'Ground' : number.startsWith('A') ? 'First' : 'Top' })),
  });
  const people: Array<[string, string, string, number, boolean, number]> = [
    // name, room, day joined, months ago, geyser, months of rent paid
    ['Asha Sample', '102', '05', 2, true, 2],
    ['Ravi Sample', '102', '01', 2, false, 3],
    ['Kabir Sample', '101', '10', 1, false, 2],
    ['Nisha Sample', 'A-1', '03', 1, true, 1],
    ['Imran Sample', 'A-2', '02', 1, false, 2],
    ['Tara Sample', 'A-2', '15', 1, false, 1],
    ['Joel Sample', 'Terrace', '01', 0, false, 0],
  ];
  for (const [i, [name, roomNumber, day, ago, geyser, paid]] of people.entries()) {
    const { tenant } = await send('POST', '/admin/tenants', {
      name, roomNumber, phone: `10000000${String(i + 2).padStart(2, '0')}`,
      email: name === 'Asha Sample' ? SAMPLE_TENANT : '', joinDate: `${back(ago)}-${day}`, rentFromMonth: back(ago),
      occupancy: 'bed', uses_geyser: geyser, depositAmount: 5000, depositMethod: i % 2 ? 'Cash' : 'UPI',
    });
    for (let m = 0; m < paid; m++) {
      const billing = back(ago - m);
      const date = `${billing}-${day}`;
      await send('POST', '/admin/payments', {
        tenantId: tenant.id, amount: tenant.rentAmount, billing_month: billing, date: date < today ? date : today,
        method: i % 2 ? 'Cash' : 'UPI', type: 'Rent',
      });
    }
    if (i < 2) await send('POST', '/admin/invoices', { kind: 'deposit_receipt', tenantIds: [tenant.id] });
  }
  await send('POST', '/admin/invoices', { kind: 'rent', month });
  await send('POST', '/admin/expenses', { title: 'Water tanker', amount: 1200, category: 'Utilities', date: `${month}-01` });
  await send('POST', '/my/complaints', { title: 'Tap is leaking', description: 'The bathroom tap drips all night.', priority: 'Medium' }, SAMPLE_TENANT);
}
