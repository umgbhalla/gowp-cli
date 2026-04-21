/** ULID-ish time-sortable id. 26 chars, crypto-random. */
const ALPH = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function ulid(): string {
  const time = Date.now();
  const timeChars: string[] = [];
  let t = time;
  for (let i = 0; i < 10; i++) {
    timeChars.unshift(ALPH[t % 32]!);
    t = Math.floor(t / 32);
  }
  const rand = new Uint8Array(16);
  crypto.getRandomValues(rand);
  const randChars: string[] = [];
  for (let i = 0; i < 16; i++) randChars.push(ALPH[rand[i]! % 32]!);
  return timeChars.join("") + randChars.join("");
}
