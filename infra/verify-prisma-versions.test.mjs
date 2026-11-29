import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyPrismaVersions } from "./verify-prisma-versions.mjs";
const manifest = { dependencies: { "@prisma/client": "6.19.3" }, devDependencies: { prisma: "6.19.3" } };
test("accepts the coordinated installed toolchain", () => assert.doesNotThrow(() => verifyPrismaVersions(manifest, "6.19.3", "6.19.3")));
test("rejects the CI failure's mismatched client major", () => assert.throws(() => verifyPrismaVersions(manifest, "6.19.3", "7.10.0"), /same exact/));
test("rejects unreviewed major upgrades even if paired", () => assert.throws(() => verifyPrismaVersions({ dependencies: { "@prisma/client": "7.10.0" }, devDependencies: { prisma: "7.10.0" } }, "7.10.0", "7.10.0"), /supported 6.x/));
