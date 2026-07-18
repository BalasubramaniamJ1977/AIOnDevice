#!/usr/bin/env node
/**
 * Downloads every model marked `bundled: true` in models.json and places it
 * where the native builds pick it up, so the shipped binary contains its
 * models and the app works offline with zero post-install downloads:
 *
 *   android/app/src/main/assets/models/<file>   (packed into the APK/AAB)
 *   ios/VoiceBank/models/<file>                 (add the folder to Xcode's
 *                                                "Copy Bundle Resources" once)
 *
 * Files are downloaded once into models-cache/ and copied, so re-running is
 * cheap. Run `npm run fetch-models` before `run-android` / archive builds.
 */
import { createWriteStream, existsSync, mkdirSync, copyFileSync, statSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const manifest = JSON.parse(readFileSync(join(root, "models.json"), "utf8"));

const cacheDir = join(root, "models-cache");
const targets = [
  join(root, "android", "app", "src", "main", "assets", "models"),
  join(root, "ios", "VoiceBank", "models"),
];

for (const dir of [cacheDir, ...targets]) mkdirSync(dir, { recursive: true });

const human = (bytes) => `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;

async function download(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let received = 0;
  let lastLog = 0;
  const progress = new Transform({
    transform(chunk, _enc, cb) {
      received += chunk.length;
      if (Date.now() - lastLog > 2000) {
        lastLog = Date.now();
        const pct = total ? ` (${Math.round((received / total) * 100)}%)` : "";
        process.stdout.write(`\r  ${human(received)}${pct}   `);
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), progress, createWriteStream(dest));
  process.stdout.write("\r");
}

const bundled = manifest.models.filter((m) => m.bundled);
if (bundled.length === 0) {
  console.log("No models marked bundled:true in models.json — nothing to do.");
  process.exit(0);
}

for (const model of bundled) {
  const cached = join(cacheDir, model.file);
  if (!existsSync(cached)) {
    console.log(`Downloading ${model.name} (${model.sizeLabel})\n  ${model.url}`);
    const tmp = `${cached}.part`;
    try {
      await download(model.url, tmp);
      copyFileSync(tmp, cached);
    } finally {
      if (existsSync(tmp)) unlinkSync(tmp);
    }
    console.log(`  cached → ${cached} (${human(statSync(cached).size)})`);
  } else {
    console.log(`${model.name}: already cached (${human(statSync(cached).size)})`);
  }
  for (const dir of targets) {
    const dest = join(dir, model.file);
    if (!existsSync(dest) || statSync(dest).size !== statSync(cached).size) {
      copyFileSync(cached, dest);
      console.log(`  bundled → ${dest}`);
    }
  }
}

console.log(
  "\nDone. Android picks assets up automatically; on iOS add the ios/VoiceBank/models " +
    "folder to the VoiceBank target's Copy Bundle Resources once (folder reference)."
);
