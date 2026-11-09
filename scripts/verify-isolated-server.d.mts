import type { PrismaClient } from "@prisma/client";
export function openVerifiedIsolatedDatabase(base: string, dataDirectory: string): Promise<PrismaClient>;
export function withVerifiedIsolatedServer<T>(base: string, dataDirectory: string, operation: () => T | Promise<T>): Promise<T>;
