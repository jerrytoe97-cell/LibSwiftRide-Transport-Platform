import type { Request, RequestHandler } from "express";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { SecurityOperationError } from "./services/security-operation.js";
import { FinancialOperationError } from "./services/financial-error.js";

export const countyId = (value: unknown) => z.uuid().parse(value);
export const countyRetryKey = (request: Request) => countyId(request.header("idempotency-key"));
export const countyRoute = (handler: RequestHandler): RequestHandler => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch((error: unknown) => {
    if (error instanceof SecurityOperationError || error instanceof FinancialOperationError) return res.status(error.status).json({ error: { code: error.code, message: error.message } });
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2028", "P2034"].includes(error.code)) return res.status(error.code === "P2002" ? 409 : 503).json({ error: { code: "COUNTY_CONFLICT", message: "The trip changed or the server is busy. Refresh and retry with the same request key" } });
    next(error);
  });
};
