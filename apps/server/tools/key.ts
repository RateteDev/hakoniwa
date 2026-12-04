import { generateKey, hashKey } from "../src/keys.ts";

const key = generateKey();
process.stdout.write(`key:  ${key}\nhash: ${hashKey(key)}\n`);
