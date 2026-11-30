import { cpSync, existsSync, mkdirSync } from 'node:fs';
const source = new URL('../node_modules/@vladmandic/face-api/model/', import.meta.url);
const target = new URL('../public/models/', import.meta.url);
if (!existsSync(source)) { console.warn('face-api models not found - run npm install first'); process.exit(0); }
mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true });
console.log('Face models copied to public/models');
