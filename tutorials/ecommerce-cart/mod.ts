import { Atom, createFs } from 'atoms';
import { createHttpHandler, defineService } from 'atoms/app';

type OrderStatus = 'pending' | 'paid' | 'cancelled';

interface CartItem {
  sku: string;
  quantity: number;
  unitPriceCents: number;
}

class Product extends Atom<Product> {
  static readonly type = 'product';
  sku = '';
  name = '';
  priceCents = 0;
  stock = 0;
  createdAt: Date = new Date();
}

class Cart extends Atom<Cart> {
  static readonly type = 'cart';
  owner = '';
  items: CartItem[] = [];
  updatedAt: Date = new Date();
}

class Order extends Atom<Order> {
  static readonly type = 'order';
  owner = '';
  items: CartItem[] = [];
  totalCents = 0;
  status: OrderStatus = 'pending';
  createdAt: Date = new Date();
  paidAt?: Date;
  cancelledAt?: Date;
}

const store = createFs('/data');
const products = store.collection(Product);
const carts = store.collection(Cart);
const orders = store.collection(Order);

interface CreateProductInput {
  sku: string;
  name: string;
  priceCents: number;
  stock: number;
}
interface ListProductsInput {
  inStock?: boolean;
}
interface GetProductInput {
  sku: string;
}
interface AddToCartInput {
  owner: string;
  sku: string;
  quantity: number;
}
interface RemoveFromCartInput {
  owner: string;
  sku: string;
}
interface OwnerInput {
  owner: string;
}
interface OrderRefInput {
  owner: string;
  orderId: string;
}
interface ListOrdersInput {
  owner?: string;
}
interface OrderIdInput {
  orderId: string;
}

function asRecord(value: unknown, method: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${method}: input must be a JSON object`);
  }
  return value as Record<string, unknown>;
}

function rejectUnknownFields(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  method: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new Error(`${method}: unknown field "${key}"`);
    }
  }
}

function readString(
  obj: Record<string, unknown>,
  field: string,
  method: string,
): string {
  const value = obj[field];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${method}: "${field}" must be a non-empty string`);
  }
  return value;
}

function readOptionalString(
  obj: Record<string, unknown>,
  field: string,
  method: string,
): string | undefined {
  const value = obj[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${method}: "${field}" must be a non-empty string`);
  }
  return value;
}

function readOptionalBoolean(
  obj: Record<string, unknown>,
  field: string,
  method: string,
): boolean | undefined {
  const value = obj[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') {
    throw new Error(`${method}: "${field}" must be a boolean`);
  }
  return value;
}

function readPositiveInt(
  obj: Record<string, unknown>,
  field: string,
  method: string,
): number {
  const value = obj[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new Error(`${method}: "${field}" must be a positive integer`);
  }
  return value;
}

function readNonNegativeInt(
  obj: Record<string, unknown>,
  field: string,
  method: string,
): number {
  const value = obj[field];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${method}: "${field}" must be a non-negative integer`);
  }
  return value;
}

function emptyCart(owner: string): Cart {
  const cart = new Cart();
  cart.owner = owner;
  cart.items = [];
  cart.updatedAt = new Date();
  return cart;
}

async function findProductBySku(sku: string): Promise<Product | null> {
  return await products.find({ where: (product) => product.sku === sku });
}

async function findCartByOwner(owner: string): Promise<Cart | null> {
  return await carts.find({ where: (cart) => cart.owner === owner });
}

async function indexProductsBySku(): Promise<Map<string, Product>> {
  const all = await products.list();
  const index = new Map<string, Product>();
  for (const product of all) {
    index.set(product.sku, product);
  }
  return index;
}

const service = defineService({
  name: 'app',
  description:
    'Small e-commerce cart and order API: products, carts and orders.',
  methods: {
    createProduct: {
      description: 'Create a product. Rejects a duplicate sku.',
      schema: {
        type: 'object',
        properties: {
          sku: { type: 'string', minLength: 1 },
          name: { type: 'string', minLength: 1 },
          priceCents: { type: 'integer', minimum: 1 },
          stock: { type: 'integer', minimum: 0 },
        },
        required: ['sku', 'name', 'priceCents', 'stock'],
        additionalProperties: false,
      },
      input(value: unknown): CreateProductInput {
        const obj = asRecord(value, 'createProduct');
        rejectUnknownFields(
          obj,
          ['sku', 'name', 'priceCents', 'stock'],
          'createProduct',
        );
        return {
          sku: readString(obj, 'sku', 'createProduct'),
          name: readString(obj, 'name', 'createProduct'),
          priceCents: readPositiveInt(obj, 'priceCents', 'createProduct'),
          stock: readNonNegativeInt(obj, 'stock', 'createProduct'),
        };
      },
      handle: async (
        _context: unknown,
        input: CreateProductInput,
      ): Promise<Product> => {
        const existing = await findProductBySku(input.sku);
        if (existing) {
          throw new Error(`Product with sku "${input.sku}" already exists`);
        }
        const product = new Product();
        product.sku = input.sku;
        product.name = input.name;
        product.priceCents = input.priceCents;
        product.stock = input.stock;
        product.createdAt = new Date();
        return await products.save(product);
      },
    },

    listProducts: {
      description: 'List products, optionally only those with stock remaining.',
      schema: {
        type: 'object',
        properties: { inStock: { type: 'boolean' } },
        additionalProperties: false,
      },
      input(value: unknown): ListProductsInput {
        const obj = asRecord(value, 'listProducts');
        rejectUnknownFields(obj, ['inStock'], 'listProducts');
        const inStock = readOptionalBoolean(obj, 'inStock', 'listProducts');
        return inStock === undefined ? {} : { inStock };
      },
      handle: async (
        _context: unknown,
        input: ListProductsInput,
      ): Promise<Product[]> => {
        if (input.inStock === true) {
          return await products.list({
            where: (product) => product.stock > 0,
            orderBy: (product) => product.createdAt,
            order: 'asc',
          });
        }
        return await products.list({
          orderBy: (product) => product.createdAt,
          order: 'asc',
        });
      },
    },

    getProduct: {
      description: 'Fetch a single product by sku.',
      schema: {
        type: 'object',
        properties: { sku: { type: 'string', minLength: 1 } },
        required: ['sku'],
        additionalProperties: false,
      },
      input(value: unknown): GetProductInput {
        const obj = asRecord(value, 'getProduct');
        rejectUnknownFields(obj, ['sku'], 'getProduct');
        return { sku: readString(obj, 'sku', 'getProduct') };
      },
      handle: async (
        _context: unknown,
        input: GetProductInput,
      ): Promise<Product> => {
        const product = await findProductBySku(input.sku);
        if (!product) {
          throw new Error(`Product not found: ${input.sku}`);
        }
        return product;
      },
    },

    addToCart: {
      description:
        'Add a quantity of a product to an owner cart, merging an existing line.',
      schema: {
        type: 'object',
        properties: {
          owner: { type: 'string', minLength: 1 },
          sku: { type: 'string', minLength: 1 },
          quantity: { type: 'integer', minimum: 1 },
        },
        required: ['owner', 'sku', 'quantity'],
        additionalProperties: false,
      },
      input(value: unknown): AddToCartInput {
        const obj = asRecord(value, 'addToCart');
        rejectUnknownFields(obj, ['owner', 'sku', 'quantity'], 'addToCart');
        return {
          owner: readString(obj, 'owner', 'addToCart'),
          sku: readString(obj, 'sku', 'addToCart'),
          quantity: readPositiveInt(obj, 'quantity', 'addToCart'),
        };
      },
      handle: async (
        _context: unknown,
        input: AddToCartInput,
      ): Promise<Cart> => {
        const product = await findProductBySku(input.sku);
        if (!product) {
          throw new Error(`Product not found: ${input.sku}`);
        }
        if (input.quantity > product.stock) {
          throw new Error(
            `Quantity ${input.quantity} exceeds available stock ${product.stock} for ${input.sku}`,
          );
        }
        const existingCart = await findCartByOwner(input.owner);
        if (!existingCart) {
          const cart = new Cart();
          cart.owner = input.owner;
          cart.items = [{
            sku: product.sku,
            quantity: input.quantity,
            unitPriceCents: product.priceCents,
          }];
          cart.updatedAt = new Date();
          return await carts.save(cart);
        }
        const currentItem = existingCart.items.find((item) =>
          item.sku === input.sku
        );
        const mergedQuantity = (currentItem ? currentItem.quantity : 0) +
          input.quantity;
        if (mergedQuantity > product.stock) {
          throw new Error(
            `Quantity ${mergedQuantity} exceeds available stock ${product.stock} for ${input.sku}`,
          );
        }
        await carts.update(existingCart.identity, (cart) => {
          const item = cart.items.find((entry) => entry.sku === input.sku);
          if (item) {
            item.quantity = mergedQuantity;
            item.unitPriceCents = product.priceCents;
          } else {
            cart.items.push({
              sku: product.sku,
              quantity: input.quantity,
              unitPriceCents: product.priceCents,
            });
          }
          cart.updatedAt = new Date();
        });
        return await carts.get(existingCart.identity);
      },
    },

    removeFromCart: {
      description: 'Remove a product line from an owner cart.',
      schema: {
        type: 'object',
        properties: {
          owner: { type: 'string', minLength: 1 },
          sku: { type: 'string', minLength: 1 },
        },
        required: ['owner', 'sku'],
        additionalProperties: false,
      },
      input(value: unknown): RemoveFromCartInput {
        const obj = asRecord(value, 'removeFromCart');
        rejectUnknownFields(obj, ['owner', 'sku'], 'removeFromCart');
        return {
          owner: readString(obj, 'owner', 'removeFromCart'),
          sku: readString(obj, 'sku', 'removeFromCart'),
        };
      },
      handle: async (
        _context: unknown,
        input: RemoveFromCartInput,
      ): Promise<Cart> => {
        const cart = await findCartByOwner(input.owner);
        if (!cart) {
          return emptyCart(input.owner);
        }
        const hasItem = cart.items.some((item) => item.sku === input.sku);
        if (!hasItem) {
          return cart;
        }
        await carts.update(cart.identity, (current) => {
          current.items = current.items.filter((item) =>
            item.sku !== input.sku
          );
          current.updatedAt = new Date();
        });
        return await carts.get(cart.identity);
      },
    },

    getCart: {
      description:
        'Fetch an owner cart, returning an empty cart when none exists.',
      schema: {
        type: 'object',
        properties: { owner: { type: 'string', minLength: 1 } },
        required: ['owner'],
        additionalProperties: false,
      },
      input(value: unknown): OwnerInput {
        const obj = asRecord(value, 'getCart');
        rejectUnknownFields(obj, ['owner'], 'getCart');
        return { owner: readString(obj, 'owner', 'getCart') };
      },
      handle: async (_context: unknown, input: OwnerInput): Promise<Cart> => {
        const cart = await findCartByOwner(input.owner);
        return cart ?? emptyCart(input.owner);
      },
    },

    checkout: {
      description:
        'Turn a cart into a pending order, decrementing stock and clearing the cart.',
      schema: {
        type: 'object',
        properties: { owner: { type: 'string', minLength: 1 } },
        required: ['owner'],
        additionalProperties: false,
      },
      input(value: unknown): OwnerInput {
        const obj = asRecord(value, 'checkout');
        rejectUnknownFields(obj, ['owner'], 'checkout');
        return { owner: readString(obj, 'owner', 'checkout') };
      },
      handle: async (_context: unknown, input: OwnerInput): Promise<Order> => {
        const cart = await findCartByOwner(input.owner);
        if (!cart || cart.items.length === 0) {
          throw new Error('Cart is empty');
        }
        const snapshot: CartItem[] = cart.items.map((item) => ({
          sku: item.sku,
          quantity: item.quantity,
          unitPriceCents: item.unitPriceCents,
        }));
        const bySku = await indexProductsBySku();
        for (const item of snapshot) {
          const product = bySku.get(item.sku);
          if (!product) {
            throw new Error(`Product not found: ${item.sku}`);
          }
          if (product.stock < item.quantity) {
            throw new Error(
              `Insufficient stock for ${item.sku}: requested ${item.quantity}, available ${product.stock}`,
            );
          }
        }
        const totalCents = snapshot.reduce(
          (sum, item) => sum + item.quantity * item.unitPriceCents,
          0,
        );
        for (const item of snapshot) {
          const product = bySku.get(item.sku);
          if (!product) continue;
          await products.update(product.identity, (current) => {
            current.stock -= item.quantity;
          });
        }
        const order = new Order();
        order.owner = input.owner;
        order.items = snapshot;
        order.totalCents = totalCents;
        order.status = 'pending';
        order.createdAt = new Date();
        const saved = await orders.save(order);
        await carts.update(cart.identity, (current) => {
          current.items = [];
          current.updatedAt = new Date();
        });
        return saved;
      },
    },

    payOrder: {
      description:
        'Mark a pending order as paid. Only the owning owner may pay it.',
      schema: {
        type: 'object',
        properties: {
          owner: { type: 'string', minLength: 1 },
          orderId: { type: 'string', minLength: 1 },
        },
        required: ['owner', 'orderId'],
        additionalProperties: false,
      },
      input(value: unknown): OrderRefInput {
        const obj = asRecord(value, 'payOrder');
        rejectUnknownFields(obj, ['owner', 'orderId'], 'payOrder');
        return {
          owner: readString(obj, 'owner', 'payOrder'),
          orderId: readString(obj, 'orderId', 'payOrder'),
        };
      },
      handle: async (
        _context: unknown,
        input: OrderRefInput,
      ): Promise<Order> => {
        const order = await orders.getOrNull(input.orderId);
        if (!order) {
          throw new Error(`Order not found: ${input.orderId}`);
        }
        if (order.owner !== input.owner) {
          throw new Error('Order does not belong to this owner');
        }
        if (order.status !== 'pending') {
          throw new Error(`Order cannot be paid because it is ${order.status}`);
        }
        await orders.update(order.identity, (current) => {
          current.status = 'paid';
          current.paidAt = new Date();
        });
        return await orders.get(order.identity);
      },
    },

    cancelOrder: {
      description: 'Cancel a pending order and restore the reserved stock.',
      schema: {
        type: 'object',
        properties: {
          owner: { type: 'string', minLength: 1 },
          orderId: { type: 'string', minLength: 1 },
        },
        required: ['owner', 'orderId'],
        additionalProperties: false,
      },
      input(value: unknown): OrderRefInput {
        const obj = asRecord(value, 'cancelOrder');
        rejectUnknownFields(obj, ['owner', 'orderId'], 'cancelOrder');
        return {
          owner: readString(obj, 'owner', 'cancelOrder'),
          orderId: readString(obj, 'orderId', 'cancelOrder'),
        };
      },
      handle: async (
        _context: unknown,
        input: OrderRefInput,
      ): Promise<Order> => {
        const order = await orders.getOrNull(input.orderId);
        if (!order) {
          throw new Error(`Order not found: ${input.orderId}`);
        }
        if (order.owner !== input.owner) {
          throw new Error('Order does not belong to this owner');
        }
        if (order.status !== 'pending') {
          throw new Error(
            `Order cannot be cancelled because it is ${order.status}`,
          );
        }
        await orders.update(order.identity, (current) => {
          current.status = 'cancelled';
          current.cancelledAt = new Date();
        });
        const bySku = await indexProductsBySku();
        for (const item of order.items) {
          const product = bySku.get(item.sku);
          if (!product) continue;
          await products.update(product.identity, (current) => {
            current.stock += item.quantity;
          });
        }
        return await orders.get(order.identity);
      },
    },

    listOrders: {
      description: 'List orders, optionally filtered by owner, newest first.',
      schema: {
        type: 'object',
        properties: { owner: { type: 'string', minLength: 1 } },
        additionalProperties: false,
      },
      input(value: unknown): ListOrdersInput {
        const obj = asRecord(value, 'listOrders');
        rejectUnknownFields(obj, ['owner'], 'listOrders');
        const owner = readOptionalString(obj, 'owner', 'listOrders');
        return owner === undefined ? {} : { owner };
      },
      handle: async (
        _context: unknown,
        input: ListOrdersInput,
      ): Promise<Order[]> => {
        if (input.owner !== undefined) {
          return await orders.list({
            where: (order) => order.owner === input.owner,
            orderBy: (order) => order.createdAt,
            order: 'desc',
          });
        }
        return await orders.list({
          orderBy: (order) => order.createdAt,
          order: 'desc',
        });
      },
    },

    getOrder: {
      description: 'Fetch a single order by its identity.',
      schema: {
        type: 'object',
        properties: { orderId: { type: 'string', minLength: 1 } },
        required: ['orderId'],
        additionalProperties: false,
      },
      input(value: unknown): OrderIdInput {
        const obj = asRecord(value, 'getOrder');
        rejectUnknownFields(obj, ['orderId'], 'getOrder');
        return { orderId: readString(obj, 'orderId', 'getOrder') };
      },
      handle: async (
        _context: unknown,
        input: OrderIdInput,
      ): Promise<Order> => {
        const order = await orders.getOrNull(input.orderId);
        if (!order) {
          throw new Error(`Order not found: ${input.orderId}`);
        }
        return order;
      },
    },
  },
});

const handler = createHttpHandler({ services: [service] });

Deno.serve({ port: 8000, hostname: '0.0.0.0' }, handler);
