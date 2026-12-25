import { afterAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GeneratorRegistryLive } from "../src/adapters/bun-generator-registry";
import { generate, writeFiles, type GenerateInput } from "../src/use-cases/openapi-service";

const UUID = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const address = {
  type: "object",
  properties: {
    line: { type: "string", minLength: 1, maxLength: 120 },
    postcode: { type: "string", pattern: "^\\d{6}$" },
  },
  required: ["line", "postcode"],
  additionalProperties: false,
};

const ORDERS = {
  openapi: "3.1.0",
  info: { title: "Orders", version: "1" },
  paths: {
    "/orders": {
      get: {
        operationId: "listOrders",
        parameters: [
          {
            name: "shopId",
            in: "query",
            required: true,
            schema: { type: "string", pattern: UUID },
          },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1 } },
          { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
          { name: "status", in: "query", schema: { enum: ["paid", "shipped", "closed"] } },
          { name: "X-Trace", in: "header", schema: { type: "string", maxLength: 1 } },
        ],
        responses: {
          "200": {
            description: "ok",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    code: { type: "integer" },
                    data: {
                      type: "object",
                      properties: { total: { type: "integer", minimum: 0 } },
                      required: ["total"],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    "/orders/{orderId}/remark": {
      parameters: [
        { name: "orderId", in: "path", required: true, schema: { type: "string", pattern: UUID } },
      ],
      put: {
        operationId: "set-order-remark",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { remark: { type: "string", maxLength: 200, pattern: "\\S" } },
                required: ["remark"],
                additionalProperties: false,
              },
            },
          },
        },
        responses: { "204": { description: "ok" } },
      },
    },
    "/orders/{orderId}/shipments": {
      post: {
        operationId: "createShipment",
        parameters: [
          {
            name: "orderId",
            in: "path",
            required: true,
            schema: { type: "string", pattern: UUID },
          },
          { name: "notify", in: "query", schema: { type: "boolean" } },
        ],
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Shipment" } } },
        },
        responses: {
          "201": {
            description: "ok",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Shipment" } } },
          },
        },
      },
    },
    "/stock/adjustments": {
      post: {
        operationId: "adjustStock",
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  reference: {
                    anyOf: [
                      {
                        type: "object",
                        properties: {
                          kind: { type: "string", enum: ["product"] },
                          productId: { type: "string", pattern: UUID },
                        },
                        required: ["kind", "productId"],
                        additionalProperties: false,
                      },
                      {
                        type: "object",
                        properties: {
                          kind: { const: "variant" },
                          productId: { type: "string", pattern: UUID },
                          variantId: { type: "string", pattern: UUID },
                        },
                        required: ["kind", "productId", "variantId"],
                        additionalProperties: false,
                      },
                    ],
                  },
                  quantity: { type: "integer", minimum: -1000, maximum: 1000, not: { const: 0 } },
                  reason: { anyOf: [{ type: "string", minLength: 1 }, { type: "null" }] },
                  unit: { anyOf: [{ enum: ["piece"] }, { enum: ["box"] }] },
                  carrier: {
                    anyOf: [
                      {
                        type: "object",
                        properties: { code: { enum: ["sf", "zto"] } },
                        required: ["code"],
                        additionalProperties: false,
                      },
                      {
                        type: "object",
                        properties: { code: { enum: ["other"] }, name: { type: "string" } },
                        required: ["code", "name"],
                        additionalProperties: false,
                      },
                    ],
                  },
                },
                required: ["reference", "quantity"],
                additionalProperties: false,
              },
            },
          },
        },
        responses: { "204": { description: "ok" } },
      },
    },
    "/categories": {
      post: {
        operationId: "saveCategory",
        requestBody: {
          content: { "application/json": { schema: { $ref: "#/components/schemas/Category" } } },
        },
        responses: { "204": { description: "ok" } },
      },
    },
  },
  components: {
    schemas: {
      Shipment: {
        type: "object",
        properties: {
          carrier: { type: "string", enum: ["sf", "zto", "yto"] },
          trackingNumber: { type: "string", minLength: 8, maxLength: 20, pattern: "^[A-Z0-9]+$" },
          shippedAt: { type: "string", format: "date-time" },
          deliverOn: { type: ["string", "null"], format: "date" },
          parcels: {
            type: "array",
            minItems: 1,
            maxItems: 3,
            items: {
              type: "object",
              properties: {
                weightKg: { type: "number", exclusiveMinimum: 0, maximum: 50, multipleOf: 0.5 },
                count: { type: "integer", exclusiveMaximum: 10 },
              },
              required: ["weightKg"],
            },
          },
          tags: { type: "array", items: { type: "string" }, uniqueItems: true },
          size: {
            type: "array",
            prefixItems: [{ type: "integer" }, { type: "integer" }],
            items: false,
          },
          labels: {
            type: "object",
            propertyNames: { pattern: "^[a-z]+$" },
            additionalProperties: { type: "string", maxLength: 10 },
            minProperties: 1,
            maxProperties: 2,
          },
          extra: {
            type: "object",
            properties: { note: { type: "string" } },
            patternProperties: { "^x-": { type: "integer" } },
            additionalProperties: false,
          },
          destination: {
            oneOf: [
              {
                type: "object",
                properties: {
                  type: { const: "pickup" },
                  storeCode: { type: "string", minLength: 3 },
                },
                required: ["type", "storeCode"],
              },
              {
                type: "object",
                properties: { type: { const: "delivery" }, address },
                required: ["type", "address"],
              },
            ],
          },
          priority: { const: 1 },
          sender: { allOf: [address, { properties: { line: { maxLength: 40 } } }] },
        },
        required: ["carrier", "trackingNumber"],
        additionalProperties: false,
      },
      Category: {
        type: "object",
        properties: {
          name: { type: "string", minLength: 1 },
          parent: { anyOf: [{ $ref: "#/components/schemas/Category" }, { type: "null" }] },
          children: { type: "array", items: { $ref: "#/components/schemas/Category" } },
          owner: { $ref: "#/components/schemas/Owner" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      Owner: {
        type: "object",
        properties: {
          id: { type: "integer" },
          favourite: { $ref: "#/components/schemas/Category" },
        },
        required: ["id"],
      },
    },
  },
};

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Loaded = Record<string, any>;

const generateFrom = async (doc: unknown, options: Partial<GenerateInput> = {}) => {
  const root = mkdtempSync(join(tmpdir(), "fizzyx-schemas-"));
  roots.push(root);
  writeFileSync(join(root, "spec.json"), JSON.stringify(doc));
  const result = await Effect.runPromise(
    generate({
      input: join(root, "spec.json"),
      output: join(root, "api"),
      client: "fetch",
      schemas: "standalone",
      ...options,
    }).pipe(Effect.provide(GeneratorRegistryLive)),
  );
  await Effect.runPromise(writeFiles(result.files, result.outputDir));
  const load = async (name: string): Promise<Loaded> => import(join(result.outputDir, name));
  return { root, result, load };
};

/** Issues as `path code limit`, so a case reads as the rule it expects to see broken. */
const issuesOf = (schema: Loaded, value: unknown): string[] =>
  (schema["~standard"].validate(value).issues ?? []).map(
    (issue: { path: Array<string | number>; code: string; limit?: unknown }) =>
      [
        issue.path.join("."),
        issue.code,
        issue.limit === undefined ? "" : JSON.stringify(issue.limit),
      ]
        .join(" ")
        .trim(),
  );

const ORDER_ID = "0193a5e2-7b1c-7def-8a3b-1234567890ab";

const shipment = () => ({
  carrier: "sf",
  trackingNumber: "SF1234567890",
  shippedAt: "2026-12-25T08:30:00+08:00",
  deliverOn: null as string | null,
  parcels: [{ weightKg: 1.5, count: 2 }],
  tags: ["fragile", "gift"],
  size: [30, 20],
  labels: { zone: "east" },
  extra: { note: "ring twice", "x-floor": 3 } as Record<string, unknown>,
  destination: {
    type: "delivery",
    address: { line: "1 Zhongshan Rd", postcode: "510000" },
  } as Record<string, unknown>,
  priority: 1,
  sender: { line: "2 Dongfeng Rd", postcode: "510030" },
});

test("a request body schema passes valid input and names each broken rule with its path and limit", async () => {
  const { load } = await generateFrom(ORDERS);
  const { createShipmentBody } = await load("schemas.ts");

  expect(createShipmentBody["~standard"].validate(shipment())).toEqual({ value: shipment() });

  const cases: Array<[string, (value: any) => void, string[]]> = [
    ["missing required property", (v) => delete v.carrier, ["carrier required"]],
    ["wrong type", (v) => (v.trackingNumber = 12345678), ['trackingNumber type "string"']],
    ["value outside enum", (v) => (v.carrier = "ems"), ['carrier enum ["sf","zto","yto"]']],
    ["too short", (v) => (v.trackingNumber = "SF12"), ["trackingNumber minLength 8"]],
    ["too long", (v) => (v.trackingNumber = "S".repeat(21)), ["trackingNumber maxLength 20"]],
    ["pattern", (v) => (v.trackingNumber = "sf-1234567"), ['trackingNumber pattern "^[A-Z0-9]+$"']],
    [
      "date-time format",
      (v) => (v.shippedAt = "2026-12-25 08:30"),
      ['shippedAt format "date-time"'],
    ],
    ["impossible date", (v) => (v.deliverOn = "2026-02-30"), ['deliverOn format "date"']],
    ["too few items", (v) => (v.parcels = []), ["parcels minItems 1"]],
    [
      "too many items",
      (v) => (v.parcels = [1, 2, 3, 4].map(() => ({ weightKg: 1 }))),
      ["parcels maxItems 3"],
    ],
    [
      "exclusive minimum",
      (v) => (v.parcels[0].weightKg = 0),
      ["parcels.0.weightKg exclusiveMinimum 0"],
    ],
    ["maximum", (v) => (v.parcels[0].weightKg = 50.5), ["parcels.0.weightKg maximum 50"]],
    ["multiple", (v) => (v.parcels[0].weightKg = 1.2), ["parcels.0.weightKg multipleOf 0.5"]],
    [
      "exclusive maximum",
      (v) => (v.parcels[0].count = 10),
      ["parcels.0.count exclusiveMaximum 10"],
    ],
    ["not an integer", (v) => (v.parcels[0].count = 1.5), ['parcels.0.count type "integer"']],
    ["duplicate item", (v) => (v.tags = ["gift", "fragile", "gift"]), ["tags.2 uniqueItems"]],
    ["item beyond the tuple", (v) => (v.size = [30, 20, 10]), ["size.2 items"]],
    ["tuple item type", (v) => (v.size = [30, "20"]), ['size.1 type "integer"']],
    ["property name", (v) => (v.labels = { Zone: "east" }), ["labels.Zone propertyNames"]],
    [
      "additional property value",
      (v) => (v.labels = { zone: "e".repeat(11) }),
      ["labels.zone maxLength 10"],
    ],
    ["too few properties", (v) => (v.labels = {}), ["labels minProperties 1"]],
    [
      "too many properties",
      (v) => (v.labels = { a: "1", b: "2", c: "3" }),
      ["labels maxProperties 2"],
    ],
    ["pattern property value", (v) => (v.extra["x-floor"] = "3"), ['extra.x-floor type "integer"']],
    ["unknown property", (v) => (v.extra.colour = "red"), ["extra.colour additionalProperties"]],
    ["unknown property at the root", (v) => (v.paid = true), ["paid additionalProperties"]],
    ["const", (v) => (v.priority = 2), ["priority const 1"]],
    [
      "allOf applies every member",
      (v) => (v.sender.line = "x".repeat(41)),
      ["sender.line maxLength 40"],
    ],
    ["null where not allowed", (v) => (v.carrier = null), ['carrier type "string"']],
    [
      "discriminated branch reports its own rule",
      (v) => (v.destination = { type: "delivery", address: { line: "", postcode: "51" } }),
      ["destination.address.line minLength 1", 'destination.address.postcode pattern "^\\\\d{6}$"'],
    ],
    [
      "unknown discriminator value lists the allowed ones",
      (v) => (v.destination = { type: "locker" }),
      ['destination.type enum ["pickup","delivery"]'],
    ],
    ["missing discriminator", (v) => (v.destination = {}), ["destination.type required"]],
    ["no branch of that type", (v) => (v.destination = "home"), ['destination type "object"']],
  ];
  for (const [name, mutate, expected] of cases) {
    const value = shipment();
    mutate(value);
    expect([name, ...issuesOf(createShipmentBody, value)]).toEqual([name, ...expected]);
  }

  // Every broken rule is reported, not only the first.
  expect(issuesOf(createShipmentBody, { trackingNumber: "x", parcels: [], paid: true })).toEqual([
    "carrier required",
    "trackingNumber minLength 8",
    'trackingNumber pattern "^[A-Z0-9]+$"',
    "parcels minItems 1",
    "paid additionalProperties",
  ]);
  // An optional property set to undefined is not sent, so it is not an unknown or invalid one.
  expect(
    issuesOf(createShipmentBody, { ...shipment(), deliverOn: undefined, paid: undefined }),
  ).toEqual([]);
});

test("query and path parameter schemas follow the request function's name and its rules", async () => {
  const { load } = await generateFrom(ORDERS);
  const schemas = await load("schemas.ts");
  const api = await load("api.ts");

  // Every generated request function reaches its input schemas by its own name.
  const parts = Object.keys(api)
    .filter((name) => typeof api[name] === "function")
    .flatMap((name) =>
      ["PathParams", "QueryParams", "Body"]
        .filter((suffix) => schemas[`${name}${suffix}`])
        .map((s) => name + s),
    );
  expect(parts.sort()).toEqual([
    "adjustStockBody",
    "createShipmentBody",
    "createShipmentPathParams",
    "createShipmentQueryParams",
    "listOrdersQueryParams",
    "saveCategoryBody",
    "setOrderRemarkBody",
    "setOrderRemarkPathParams",
  ]);

  expect(
    issuesOf(schemas.listOrdersQueryParams, { shopId: ORDER_ID, page: 2, status: "paid" }),
  ).toEqual([]);
  expect(
    issuesOf(schemas.listOrdersQueryParams, { page: 0, pageSize: 101, status: "lost" }),
  ).toEqual([
    "shopId required",
    "page minimum 1",
    "pageSize maximum 100",
    'status enum ["paid","shipped","closed"]',
  ]);
  // Header parameters are not arguments of the request function, and extra query keys are
  // allowed by its parameter type.
  expect(
    issuesOf(schemas.listOrdersQueryParams, { shopId: ORDER_ID, "X-Trace": "long", other: 1 }),
  ).toEqual([]);

  // A path parameter declared on the path item is validated like one declared on the operation.
  expect(issuesOf(schemas.setOrderRemarkPathParams, { orderId: ORDER_ID })).toEqual([]);
  expect(issuesOf(schemas.setOrderRemarkPathParams, { orderId: "42" })).toEqual([
    `orderId pattern "${UUID}"`,
  ]);
  expect(issuesOf(schemas.createShipmentPathParams, {})).toEqual(["orderId required"]);
  expect(issuesOf(schemas.setOrderRemarkBody, { remark: "   " })).toEqual([
    'remark pattern "\\\\S"',
  ]);
  expect(issuesOf(schemas.setOrderRemarkBody, { remark: "leave at the door" })).toEqual([]);
});

test("unions accept null where the document does and report the branch the value was meant for", async () => {
  const { load } = await generateFrom(ORDERS);
  const { adjustStockBody } = await load("schemas.ts");
  const product = { kind: "product", productId: ORDER_ID };

  expect(
    issuesOf(adjustStockBody, { reference: product, quantity: -3, reason: null, unit: "box" }),
  ).toEqual([]);
  expect(issuesOf(adjustStockBody, { reference: product, quantity: 5, reason: "" })).toEqual([
    "reason minLength 1",
  ]);
  // The branch is chosen by the property every branch pins, though no discriminator is stated.
  expect(
    issuesOf(adjustStockBody, { reference: { kind: "variant", productId: ORDER_ID }, quantity: 1 }),
  ).toEqual(["reference.variantId required"]);
  expect(
    issuesOf(adjustStockBody, { reference: { ...product, variantId: ORDER_ID }, quantity: 1 }),
  ).toEqual(["reference.variantId additionalProperties"]);
  expect(issuesOf(adjustStockBody, { reference: { kind: "bundle" }, quantity: 1 })).toEqual([
    'reference.kind enum ["product","variant"]',
  ]);
  // Branches that each list several values of their own are told apart the same way.
  const carried = (carrier: unknown) =>
    issuesOf(adjustStockBody, { reference: product, quantity: 1, carrier });
  expect(carried({ code: "zto" })).toEqual([]);
  expect(carried({ code: "other" })).toEqual(["carrier.name required"]);
  expect(carried({ code: "fedex" })).toEqual(['carrier.code enum ["sf","zto","other"]']);
  expect(issuesOf(adjustStockBody, { reference: product, quantity: 0 })).toEqual(["quantity not"]);
  expect(issuesOf(adjustStockBody, { reference: product, quantity: 1001 })).toEqual([
    "quantity maximum 1000",
  ]);
  expect(issuesOf(adjustStockBody, { reference: product, quantity: 1, unit: "pallet" })).toEqual([
    'unit enum ["piece","box"]',
  ]);
});

test("schemas that refer to themselves and each other validate deep values", async () => {
  const { load } = await generateFrom(ORDERS);
  const { saveCategoryBody } = await load("schemas.ts");

  let deep: Record<string, unknown> = {
    name: "leaf",
    owner: { id: 1, favourite: { name: "liked" } },
  };
  for (let level = 0; level < 40; level += 1)
    deep = { name: `level ${level}`, parent: null, children: [deep] };
  expect(issuesOf(saveCategoryBody, deep)).toEqual([]);

  const broken = {
    name: "root",
    children: [
      { name: "a" },
      {
        name: "b",
        children: [{ name: "", owner: { id: "7", favourite: { name: "x", extra: 1 } } }],
      },
    ],
    parent: { name: "top", parent: { children: [] } },
  };
  expect(issuesOf(saveCategoryBody, broken)).toEqual([
    "children.1.children.0.name minLength 1",
    'children.1.children.0.owner.id type "integer"',
    "children.1.children.0.owner.favourite.extra additionalProperties",
    "parent.parent.name required",
  ]);
});

test("OpenAPI 3.0 nullable, boolean exclusive bounds and discriminator mapping are honoured", async () => {
  const { load } = await generateFrom({
    openapi: "3.0.3",
    info: { title: "Legacy", version: "1" },
    paths: {
      "/payments": {
        post: {
          operationId: "pay",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    amount: {
                      type: "number",
                      minimum: 0,
                      exclusiveMinimum: true,
                      maximum: 100,
                      exclusiveMaximum: false,
                    },
                    memo: { type: "string", nullable: true, maxLength: 5 },
                    payer: { $ref: "#/components/schemas/Payer", nullable: true },
                    retries: { type: "integer", format: "int32" },
                    method: {
                      oneOf: [
                        { $ref: "#/components/schemas/Card" },
                        { $ref: "#/components/schemas/Wallet" },
                      ],
                      discriminator: {
                        propertyName: "via",
                        mapping: { card: "#/components/schemas/Card" },
                      },
                    },
                    receipt: {
                      oneOf: [
                        { $ref: "#/components/schemas/ByEmail" },
                        { $ref: "#/components/schemas/BySms" },
                      ],
                      discriminator: {
                        propertyName: "channel",
                        mapping: {
                          email: "#/components/schemas/ByEmail",
                          sms: "#/components/schemas/BySms",
                        },
                      },
                    },
                  },
                  required: ["amount", "method"],
                },
              },
            },
          },
          responses: { "204": { description: "ok" } },
        },
      },
    },
    components: {
      schemas: {
        Payer: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        Card: {
          type: "object",
          properties: { via: { type: "string" }, last4: { type: "string", pattern: "^\\d{4}$" } },
          required: ["via", "last4"],
        },
        Wallet: {
          type: "object",
          properties: { via: { type: "string" }, account: { type: "string", minLength: 3 } },
          required: ["via", "account"],
        },
        // Both branches allow every channel; only the mapping says which one a value selects.
        ByEmail: {
          type: "object",
          properties: { channel: { enum: ["email", "sms"] }, address: { type: "string" } },
          required: ["channel", "address"],
        },
        BySms: {
          type: "object",
          properties: { channel: { enum: ["email", "sms"] }, phone: { type: "string" } },
          required: ["channel", "phone"],
        },
      },
    },
  });
  const { payBody } = await load("schemas.ts");
  const card = { via: "card", last4: "4242" };

  expect(
    issuesOf(payBody, { amount: 0.01, memo: null, payer: null, retries: 3, method: card }),
  ).toEqual([]);
  expect(issuesOf(payBody, { amount: 0, method: card })).toEqual(["amount exclusiveMinimum 0"]);
  expect(issuesOf(payBody, { amount: 100, method: card })).toEqual([]);
  expect(issuesOf(payBody, { amount: 1, memo: "too long", method: card })).toEqual([
    "memo maxLength 5",
  ]);
  expect(issuesOf(payBody, { amount: 1, payer: {}, method: card })).toEqual(["payer.id required"]);
  expect(issuesOf(payBody, { amount: 1, retries: 2 ** 31, method: card })).toEqual([
    "retries maximum 2147483647",
  ]);
  // The mapping names `card`; a schema without a mapping entry is selected by its own name.
  expect(issuesOf(payBody, { amount: 1, method: { via: "Wallet", account: "ab" } })).toEqual([
    "method.account minLength 3",
  ]);
  expect(issuesOf(payBody, { amount: 1, method: { via: "card", last4: "42" } })).toEqual([
    'method.last4 pattern "^\\\\d{4}$"',
  ]);
  expect(issuesOf(payBody, { amount: 1, method: { via: "cash" } })).toEqual([
    'method.via enum ["card","Wallet"]',
  ]);
  const receipt = (value: unknown) =>
    issuesOf(payBody, { amount: 1, method: card, receipt: value });
  expect(receipt({ channel: "sms", phone: "13800000000" })).toEqual([]);
  expect(receipt({ channel: "sms", address: "a@example.com" })).toEqual(["receipt.phone required"]);
});

test("rules that cannot be carried over are reported with their place, and the rest still hold", async () => {
  const { load, result } = await generateFrom({
    openapi: "3.1.0",
    info: { title: "Edge", version: "1" },
    paths: {
      "/items": {
        post: {
          operationId: "createItem",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    sku: { type: "string", pattern: "(?<=SKU-)\\d+", maxLength: 12 },
                    code: { type: "string", pattern: "([a-z", minLength: 2 },
                    flag: { type: "string", pattern: "(?i:on|off)" },
                    letters: { type: "string", pattern: "^\\p{L}+$" },
                    currency: { type: "string", format: "currency", minLength: 3 },
                    tree: {
                      type: "object",
                      properties: {
                        depth: { type: "integer" },
                        child: {
                          $ref: "#/paths/~1items/post/requestBody/content/application~1json/schema/properties/tree",
                        },
                      },
                    },
                    when: { type: "string", if: { minLength: 3 }, else: { maxLength: 5 } },
                    list: { type: "array", contains: { type: "integer" }, maxItems: 2 },
                  },
                },
              },
            },
          },
          responses: { "204": { description: "ok" } },
        },
      },
    },
  });
  const { createItemBody, registerFormat } = await load("schemas.ts");

  const body = "#/paths/~1items/post/requestBody/content/application~1json/schema/properties";
  expect(
    result.schemas?.diagnostics.map(({ code, pointer, subject }) => ({ code, pointer, subject })),
  ).toEqual([
    { code: "non-portable-pattern", pointer: `${body}/sku/pattern`, subject: "(?<=SKU-)\\d+" },
    { code: "invalid-pattern", pointer: `${body}/code/pattern`, subject: "([a-z" },
    { code: "non-portable-pattern", pointer: `${body}/flag/pattern`, subject: "(?i:on|off)" },
    { code: "unchecked-format", pointer: `${body}/currency/format`, subject: "currency" },
    { code: "unresolved-ref", pointer: `${body}/tree/properties/child`, subject: `${body}/tree` },
    { code: "unsupported-keyword", pointer: `${body}/when/if`, subject: "if" },
    { code: "unsupported-keyword", pointer: `${body}/when/else`, subject: "else" },
    { code: "unsupported-keyword", pointer: `${body}/list/contains`, subject: "contains" },
  ]);

  // What was reported is not enforced; every other rule on the same property is.
  expect(
    issuesOf(createItemBody, { sku: "anything", code: "((", flag: "ON", when: "abcdefgh" }),
  ).toEqual([]);
  // A schema that refers to itself outside components is followed once, then left open.
  expect(
    issuesOf(createItemBody, {
      tree: { depth: "0", child: { depth: "1", child: { depth: "2" } } },
    }),
  ).toEqual(['tree.depth type "integer"', 'tree.child.depth type "integer"']);
  expect(issuesOf(createItemBody, { sku: "x".repeat(13), code: "a", list: [1, 2, 3] })).toEqual([
    "sku maxLength 12",
    "code minLength 2",
    "list maxItems 2",
  ]);
  // A pattern that needs Unicode mode is compiled in it.
  expect(issuesOf(createItemBody, { letters: "发货" })).toEqual([]);
  expect(issuesOf(createItemBody, { letters: "发货1" })).toEqual(['letters pattern "^\\\\p{L}+$"']);

  // A format without a generated check is enforced once the application supplies one.
  expect(issuesOf(createItemBody, { currency: "cny" })).toEqual([]);
  registerFormat("currency", (value: string) => /^[A-Z]{3}$/.test(value));
  expect(issuesOf(createItemBody, { currency: "cny" })).toEqual(['currency format "currency"']);
  expect(issuesOf(createItemBody, { currency: "CNY" })).toEqual([]);
});

test("response schemas are generated only on request and describe what the client returns", async () => {
  const without = await generateFrom(ORDERS);
  const requestOnly = await without.load("schemas.ts");
  expect(Object.keys(requestOnly).filter((name) => name.endsWith("Response"))).toEqual([]);
  expect(without.result.schemas?.exports.response).toBe(0);

  const { load } = await generateFrom(ORDERS, { schemasResponses: true });
  const schemas = await load("schemas.ts");
  // The client unwraps `{ code, data }`, so the schema is the one for `data`.
  expect(issuesOf(schemas.listOrdersResponse, { total: 3 })).toEqual([]);
  expect(issuesOf(schemas.listOrdersResponse, { total: -1 })).toEqual(["total minimum 0"]);
  expect(issuesOf(schemas.createShipmentResponse, { carrier: "sf" })).toEqual([
    "trackingNumber required",
  ]);
});

test("without the option the output is what it was, and with it only the schemas file is added", async () => {
  for (const options of [
    { client: "fetch" },
    { client: "wx" },
    {
      client: "fetch",
      stateManagement: "tanstack-query",
      schemasName: "validation.ts",
      schemasResponses: true,
    },
  ] satisfies Array<Partial<GenerateInput>>) {
    const plain = await generateFrom(ORDERS, {
      ...options,
      schemas: undefined,
      schemasName: undefined,
    });
    const withSchemas = await generateFrom(ORDERS, options);
    const schemasFile = options.schemasName ?? "schemas.ts";

    expect(plain.result.schemas).toBeUndefined();
    expect(withSchemas.result.files.filter((file) => file.path !== schemasFile)).toEqual(
      plain.result.files,
    );
    const schemas = await withSchemas.load(schemasFile);
    expect(issuesOf(schemas.setOrderRemarkBody, { remark: "" })).toEqual([
      'remark pattern "\\\\S"',
    ]);
  }
});

test("schemas implement Standard Schema v1 and the typed helper returns the same result", async () => {
  const { load } = await generateFrom(ORDERS);
  const { setOrderRemarkBody, validate } = await load("schemas.ts");

  expect(setOrderRemarkBody["~standard"].version).toBe(1);
  expect(setOrderRemarkBody["~standard"].vendor).toBe("fizzyx");
  expect(validate(setOrderRemarkBody, { remark: "ok" })).toEqual({ value: { remark: "ok" } });
  const failure = validate(setOrderRemarkBody, { remark: 5, extra: true });
  expect(failure.value).toBeUndefined();
  expect(failure.issues).toEqual([
    { code: "type", path: ["remark"], limit: "string", message: "type: string" },
    {
      code: "additionalProperties",
      path: ["extra"],
      limit: undefined,
      message: "additionalProperties",
    },
  ]);
  // Non-JSON numbers are refused rather than sent as null.
  expect(issuesOf(setOrderRemarkBody, { remark: Number.NaN })).toEqual(['remark type "string"']);
});

test("importing one schema costs the same however many others the file holds", async () => {
  const bundleOne = async (doc: unknown) => {
    const { result } = await generateFrom(doc);
    const entry = join(result.outputDir, "entry.ts");
    writeFileSync(
      entry,
      'import { setOrderRemarkBody } from "./schemas"\n;(globalThis as any).picked = setOrderRemarkBody\n',
    );
    const build = await Bun.build({ entrypoints: [entry], minify: true, target: "browser" });
    expect(build.success).toBe(true);
    const bundle = await build.outputs[0]!.text();
    const bundled = join(result.outputDir, "bundle.mjs");
    writeFileSync(bundled, bundle);
    return { bundle, bundled };
  };
  const grown = structuredClone(ORDERS) as any;
  for (let index = 0; index < 40; index += 1) {
    grown.paths[`/extra/${index}`] = {
      post: {
        operationId: `extra${index}`,
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: { [`field${index}`]: { type: "string", maxLength: 1000 + index } },
              },
            },
          },
        },
        responses: { "204": { description: "ok" } },
      },
    };
  }

  const small = await bundleOne(ORDERS);
  const large = await bundleOne(grown);
  expect(large.bundle.length).toBe(small.bundle.length);
  await import(large.bundled);
  expect(issuesOf((globalThis as any).picked, { remark: "x".repeat(201) })).toEqual([
    "remark maxLength 200",
  ]);
});

test("generated schemas typecheck against the client's types, even when a type is named Schema", async () => {
  const doc = structuredClone(ORDERS) as any;
  doc.components.schemas.Schema = { type: "object", properties: { id: { type: "string" } } };
  doc.components.schemas.SchemaIssue = { type: "string", maxLength: 3 };
  doc.paths["/schemas"] = {
    post: {
      operationId: "saveSchema",
      requestBody: {
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                schema: { $ref: "#/components/schemas/Schema" },
                issue: { $ref: "#/components/schemas/SchemaIssue" },
              },
            },
          },
        },
      },
      responses: { "204": { description: "ok" } },
    },
  };
  const { root, result, load } = await generateFrom(doc, { schemasResponses: true });
  writeFileSync(
    join(result.outputDir, "usage.ts"),
    [
      'import { createShipment, saveSchema, type CreateShipmentPathParams } from "./api"',
      'import { createShipmentBody, createShipmentPathParams, saveSchemaBody, validate } from "./schemas"',
      'import type { Schema, SchemaIssue } from "./schemas"',
      'import type { Shipment } from "./types"',
      "// The value a schema accepts is the value the request function takes.",
      "export async function send(input: unknown, params: unknown): Promise<ReadonlyArray<SchemaIssue>> {",
      "  const body = validate(createShipmentBody, input)",
      "  const path = validate(createShipmentPathParams, params)",
      "  if (body.issues) return body.issues",
      "  if (path.issues) return path.issues",
      "  await createShipment(path.value, body.value)",
      "  const saved = validate(saveSchemaBody, input)",
      "  if (!saved.issues) await saveSchema(saved.value)",
      "  return []",
      "}",
      "export const typed: Schema<Shipment> = createShipmentBody",
      "export const pathTyped: Schema<CreateShipmentPathParams> = createShipmentPathParams",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        lib: ["ESNext", "DOM"],
        target: "ESNext",
        module: "Preserve",
        moduleResolution: "bundler",
        strict: true,
        noEmit: true,
        noUncheckedIndexedAccess: true,
        verbatimModuleSyntax: true,
        isolatedModules: true,
        types: [],
      },
      include: ["api/*.ts"],
    }),
  );
  const tsc = Bun.spawnSync(
    [join(import.meta.dir, "..", "node_modules", ".bin", "tsc"), "-p", root],
    {
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(tsc.stdout.toString() + tsc.stderr.toString()).toBe("");
  expect(tsc.exitCode).toBe(0);

  const { saveSchemaBody } = await load("schemas.ts");
  expect(issuesOf(saveSchemaBody, { schema: { id: 1 }, issue: "long" })).toEqual([
    'schema.id type "string"',
    "issue maxLength 3",
  ]);
});

test("the CLI takes the option from flags or the config file and refuses an unknown target", async () => {
  const root = mkdtempSync(join(tmpdir(), "fizzyx-schemas-cli-"));
  roots.push(root);
  writeFileSync(join(root, "spec.json"), JSON.stringify(ORDERS));
  const run = (args: string[]) =>
    Bun.spawnSync(
      ["bun", "run", join(import.meta.dir, "..", "src", "main.ts"), "openapi", ...args],
      {
        cwd: root,
        stdout: "pipe",
        stderr: "pipe",
      },
    ).exitCode;

  const flags = run([
    "generate",
    "-i",
    "spec.json",
    "-o",
    "by-flag",
    "-c",
    "wx",
    "--schemas",
    "standalone",
    "--schemas-name",
    "rules.ts",
  ]);
  expect(flags).toBe(0);
  const byFlag = await import(join(root, "by-flag", "rules.ts"));
  expect(issuesOf(byFlag.setOrderRemarkBody, {})).toEqual(["remark required"]);

  const unknown = run([
    "generate",
    "-i",
    "spec.json",
    "-o",
    "nope",
    "-c",
    "fetch",
    "--schemas",
    "zod",
  ]);
  expect(unknown).not.toBe(0);
  expect(existsSync(join(root, "nope"))).toBe(false);

  writeFileSync(
    join(root, ".fizzyx.yaml"),
    "openapi:\n  - input: ./spec.json\n    output: ./by-config\n    client: fetch\n    schemas: standalone\n    schemasResponses: true\n",
  );
  expect(run(["generate"])).toBe(0);
  const byConfig = await import(join(root, "by-config", "schemas.ts"));
  expect(issuesOf(byConfig.listOrdersResponse, { total: "3" })).toEqual(['total type "integer"']);
});
