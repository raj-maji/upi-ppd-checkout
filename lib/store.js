'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const EMPTY_DB = {
  version: 2,
  users: {},
  emailToUserId: {},
  orders: {},
  usedUtrs: {},
  usedGatewayPayments: {},
};

class OrderStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.dataDir = path.dirname(filePath);
    this.state = null;
    this.queue = Promise.resolve();
  }

  async init() {
    await fs.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.orders && typeof parsed.orders === 'object') {
        const users = parsed.users && typeof parsed.users === 'object' ? parsed.users : {};
        const emailToUserId =
          parsed.emailToUserId && typeof parsed.emailToUserId === 'object'
            ? parsed.emailToUserId
            : {};
        this.state = {
          version: 2,
          users,
          emailToUserId,
          orders: parsed.orders,
          usedUtrs: parsed.usedUtrs && typeof parsed.usedUtrs === 'object' ? parsed.usedUtrs : {},
          usedGatewayPayments:
            parsed.usedGatewayPayments && typeof parsed.usedGatewayPayments === 'object'
              ? parsed.usedGatewayPayments
              : {},
        };
        return;
      }
      throw new Error('Order database file has unexpected structure');
    } catch (err) {
      if (err.code !== 'ENOENT') {
        const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
        try {
          await fs.rename(this.filePath, backupPath);
        } catch {
          // Ignore backup rename failure if file is unreadable
        }
      }
      this.state = structuredClone(EMPTY_DB);
      await this._persist();
    }
  }

  _runExclusive(fn) {
    const task = this.queue.then(() => fn());
    this.queue = task.catch(() => {});
    return task;
  }

  async _persist() {
    const tmpPath = `${this.filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const json = JSON.stringify(this.state, null, 2);
    await fs.writeFile(tmpPath, json, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmpPath, this.filePath);
  }

  async getOrder(orderId) {
    if (!this.state) await this.init();
    const order = this.state.orders[orderId];
    return order ? structuredClone(order) : null;
  }

  async findOrderByGatewayOrderId(gatewayOrderId) {
    if (!this.state) await this.init();
    if (!gatewayOrderId) return null;
    for (const order of Object.values(this.state.orders)) {
      if (order.gatewayOrderId === gatewayOrderId) {
        return structuredClone(order);
      }
    }
    return null;
  }

  async listOrders() {
    if (!this.state) await this.init();
    return Object.values(this.state.orders)
      .map((order) => structuredClone(order))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async listOrdersByUserId(userId) {
    if (!this.state) await this.init();
    if (!userId) return [];
    return Object.values(this.state.orders)
      .filter((order) => order.userId === userId)
      .map((order) => structuredClone(order))
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async getUserById(userId) {
    if (!this.state) await this.init();
    const user = this.state.users[userId];
    return user ? structuredClone(user) : null;
  }

  async getUserByEmail(email) {
    if (!this.state) await this.init();
    const normalized = String(email || '').trim().toLowerCase();
    const userId = this.state.emailToUserId[normalized];
    if (!userId) return null;
    const user = this.state.users[userId];
    return user ? structuredClone(user) : null;
  }

  async createUser(user) {
    return this._runExclusive(async () => {
      if (!this.state) await this.init();
      const email = String(user.email || '').trim().toLowerCase();
      if (this.state.emailToUserId[email]) {
        const err = new Error('An account with this email already exists.');
        err.code = 'EMAIL_EXISTS';
        throw err;
      }
      this.state.users[user.id] = structuredClone(Object.assign({}, user, { email }));
      this.state.emailToUserId[email] = user.id;
      await this._persist();
      return structuredClone(this.state.users[user.id]);
    });
  }

  async createOrder(order) {
    return this._runExclusive(async () => {
      if (!this.state) await this.init();
      if (this.state.orders[order.id]) {
        throw new Error('Order ID collision');
      }
      this.state.orders[order.id] = structuredClone(order);
      await this._persist();
      return structuredClone(order);
    });
  }

  async mutate(mutator) {
    return this._runExclusive(async () => {
      if (!this.state) await this.init();
      const result = await mutator(this.state);
      if (result && result.dirty) {
        await this._persist();
      }
      return result ? result.value : undefined;
    });
  }
}

module.exports = OrderStore;
