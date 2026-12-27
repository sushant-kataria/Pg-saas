/**
 * What the website says about data. Each line has to be true of the live setup, so check it here
 * when storage, sign-in or hosting changes. Say nothing about backups until they are set up.
 */
export const DATA_PROTECTION: Array<[title: string, text: string]> = [
  ['Encrypted', 'Your data is encrypted in storage, and on its way between your phone and our server.'],
  ['Each PG kept apart', "The server checks who is signed in on every request, so another PG's owner can't open your records."],
  ['ID photos kept private', 'IDs, photos and payment screenshots are in private storage. A link to one stops working within an hour.'],
  ['Tenants see only their own record', "A tenant's sign-in never opens another tenant's rent, phone number or ID."],
  ['Stored in India', 'PG records and photos are stored in Mumbai.'],
  ['Your password stays out of KirayePay', 'Sign-in is run by WorkOS, a sign-in company. We never see or keep your password.'],
];

/** The three that matter most just before someone types their details. */
export const DATA_PROTECTION_SHORT = [
  'Encrypted in storage and on its way to us',
  "Kept apart from every other PG's records",
  'ID photos in private storage in Mumbai',
];
