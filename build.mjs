import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { zipSync } from "fflate";

await mkdir("dist", { recursive: true });
const fflateLicense = await readFile("node_modules/fflate/LICENSE", "utf8");
await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "es2020",
  external: ["obsidian"],
  charset: "utf8",
  banner: { js: `/* fflate\n${fflateLicense.trim()}\n*/` },
});
await Promise.all(["manifest.json", "styles.css"].map((name) => copyFile(name, `dist/${name}`)));
const files = await Promise.all(["manifest.json", "main.js", "styles.css"].map(async (name) =>
  [`kuling/${name}`, await readFile(`dist/${name}`)]));
const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
await writeFile(`dist/kuling-${manifest.version}.zip`, zipSync(Object.fromEntries(files)));
