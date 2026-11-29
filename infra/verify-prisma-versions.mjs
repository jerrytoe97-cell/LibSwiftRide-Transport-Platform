import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
export function verifyPrismaVersions(manifest, cli, client) {
  const expected = manifest.dependencies["@prisma/client"];
  if (!/^6\.\d+\.\d+$/.test(expected) || manifest.devDependencies.prisma !== expected || cli !== expected || client !== expected) {
    throw new Error("Prisma CLI and @prisma/client must use the same exact supported 6.x version. Coordinate upgrades before generating or deploying.");
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const require = createRequire(new URL("../apps/api/package.json", import.meta.url));
  verifyPrismaVersions(require("./package.json"), require("prisma/package.json").version, require("@prisma/client/package.json").version);
  console.log("Prisma CLI/client version check passed.");
}
