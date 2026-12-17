import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { zipSync } from "fflate";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
if (manifest.version !== pkg.version) throw new Error("manifest.json 与 package.json 的版本号不一致。");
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
await writeFile(`dist/kuling-${manifest.version}.zip`, zipSync(Object.fromEntries(files)));

if (process.argv.includes("--source")) {
  // Keep private notes, settings and previous releases out of the source archive.
  const paths = [
    ".gitignore", "README.md", "CHANGELOG.md", "build.mjs", "manifest.json", "package.json",
    "styles.css", "tsconfig.json", "docs/usage.md", "docs/development.md", "docs/github.md",
  ];
  for (const [folder, suffix] of [["src", ".ts"], ["tests", ".test.mjs"]]) {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(suffix)) paths.push(`${folder}/${entry.name}`);
    }
  }
  const sources = await Promise.all(paths.sort().map(async (path) => [path, await readFile(path)]));
  await writeFile(`dist/kuling-${manifest.version}-source.zip`, zipSync(Object.fromEntries(sources)));
}
