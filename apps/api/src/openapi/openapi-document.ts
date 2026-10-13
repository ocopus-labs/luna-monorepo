import 'reflect-metadata';
import type { INestApplication, Type } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import {
  DocumentBuilder,
  SwaggerModule,
  type OpenAPIObject,
} from '@nestjs/swagger';
import {
  GLOBAL_PREFIX,
  GLOBAL_PREFIX_OPTIONS,
} from 'src/lib/common/utils/global-prefix';
import { COMPANY_NAME, PRODUCT_NAME } from 'src/lib/branding/brand';

/**
 * Builds the OpenAPI document without starting the HTTP server and without a
 * database, Redis or any secrets.
 *
 * Approach: walk `AppModule`'s static module metadata (`imports` /
 * `controllers`, including dynamic modules and `forwardRef`s) to find every
 * controller the real app mounts, then compile a throwaway testing module that
 * declares only those controllers, with `useMocker` supplying an inert stub
 * for every constructor dependency. Nothing connects: no provider of the real
 * module graph (Prisma, BullMQ, Redis cache/throttler, Better Auth, Socket.IO)
 * is ever instantiated, and `app.init()`/`listen()` are never called, so no
 * lifecycle hook or scheduler runs. Swagger only needs the controllers' route
 * and DTO metadata, which this preserves exactly.
 *
 * The alternative, `Test.createTestingModule({ imports: [AppModule] })` with
 * Prisma/Redis overridden, still constructs ~150 real providers, several of
 * which open sockets or read required env vars in their constructors; every
 * new provider like that would break the export. This approach only depends
 * on controllers being decorated, which is what the spec describes anyway.
 */

type ModuleRef = Type<unknown> | { module?: Type<unknown> } | undefined;

function unwrap(ref: unknown): unknown {
  // forwardRef(() => X)
  if (ref && typeof ref === 'object' && 'forwardRef' in ref) {
    return (ref as { forwardRef: () => unknown }).forwardRef();
  }
  return ref;
}

/** Every controller reachable from `root`, in a stable order. */
export function collectControllers(root: Type<unknown>): Type<unknown>[] {
  const seen = new Set<unknown>();
  const controllers = new Set<Type<unknown>>();
  const visit = (ref: unknown) => {
    const mod = unwrap(ref) as ModuleRef;
    if (!mod || seen.has(mod)) return;
    seen.add(mod);
    const isDynamic = typeof mod === 'object';
    const cls = isDynamic ? mod.module : mod;
    const meta = (key: string): unknown[] => [
      ...((cls && (Reflect.getMetadata(key, cls) as unknown[] | undefined)) ??
        []),
      ...((isDynamic &&
        ((mod as Record<string, unknown>)[key] as unknown[] | undefined)) ||
        []),
    ];
    for (const c of meta(MODULE_METADATA.CONTROLLERS)) {
      controllers.add(c as Type<unknown>);
    }
    for (const i of meta(MODULE_METADATA.IMPORTS)) visit(i);
  };
  visit(root);
  return [...controllers].sort((a, b) => a.name.localeCompare(b.name));
}

/** A stub that answers any property access or call with another stub. */
function inertStub(): unknown {
  const fn = () => undefined;
  return new Proxy(fn, {
    get: (_t, prop) => (prop === 'then' ? undefined : inertStub()),
    apply: () => inertStub(),
  });
}

export async function createDocumentApp(
  controllers: Type<unknown>[],
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({ controllers })
    .useMocker(() => inertStub())
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  app.setGlobalPrefix(GLOBAL_PREFIX, GLOBAL_PREFIX_OPTIONS);
  return app;
}

export function buildOpenApiDocument(
  app: INestApplication,
  version: string,
): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle(`${PRODUCT_NAME} API`)
    .setDescription(
      `${PRODUCT_NAME} by ${COMPANY_NAME}. Generated from the NestJS controllers and DTOs (apps/api). Do not edit: run \`pnpm turbo run contract:generate\`.`,
    )
    .setVersion(version)
    .addCookieAuth('better-auth.session_token')
    .build();
  // Name only: the domain (and so a contact URL or email) isn't chosen yet.
  config.info.contact = { name: COMPANY_NAME };
  return SwaggerModule.createDocument(app, config, {
    operationIdFactory: (controllerKey, methodKey) =>
      `${controllerKey}_${methodKey}`,
  });
}
