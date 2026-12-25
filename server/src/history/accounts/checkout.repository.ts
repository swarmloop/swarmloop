import { Injectable, Optional } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { resolveCheckoutPath } from '../../config/agents/checkout-path';
import { AppConfig } from '../../config/env/env';
import { LiveHub } from '../../live/live.hub';
import { CheckoutEntity, PasteEntity } from '../entities';
import { RunOpenItems } from '../runs/run-open-items';
import { transaction } from '../database/transaction';
import { root } from '../files/run-paths';

@Injectable()
export class CheckoutRepository {
  constructor(
    @InjectRepository(CheckoutEntity) private readonly checkouts: Repository<CheckoutEntity>,
    @InjectRepository(PasteEntity) private readonly pastes: Repository<PasteEntity>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly openItems: RunOpenItems,
    private readonly config: AppConfig,
    @Optional() private readonly live?: LiveHub,
  ) {}

  async listCheckouts(): Promise<CheckoutEntity[]> {
    return this.checkouts.find({ order: { name: 'ASC' } });
  }

  /** Saves the checkout; an origin that is given is stored, and one that is absent leaves the stored origin as it is. */
  async saveCheckout(name: string, path: string, origin?: string): Promise<void> {
    const existing = await this.checkouts.findOne({ where: { name } });
    if (existing) {
      existing.path = path;
      if (origin !== undefined) existing.origin = origin;
      await this.checkouts.save(existing);
      return;
    }
    await this.checkouts.save(this.checkouts.create({ name, path, origin: origin ?? null }));
  }

  /** The stored origin url of a checkout: null with no row or none stored yet, '' for a checkout with no origin remote. */
  async originOf(name: string): Promise<string | null> {
    return (await this.checkouts.findOne({ where: { name } }))?.origin ?? null;
  }

  /** The folder of a checkout on this machine, or null when no checkout has that name. */
  async pathOf(name: string): Promise<string | null> {
    const checkout = await this.checkouts.findOne({ where: { name } });
    return checkout
      ? resolveCheckoutPath(root(this.config), this.config.env.CHECKOUTS_ROOT, name, checkout.path)
      : null;
  }

  /** The stored origin of each of `names` in one read; a name with no row has no entry, and no names send nothing. */
  async originsOf(names: string[]): Promise<Map<string, string | null>> {
    if (names.length === 0) {
      return new Map();
    }
    const found = await this.checkouts.find({ where: { name: In(names) }, select: { name: true, origin: true } });
    return new Map(found.map((checkout) => [checkout.name, checkout.origin]));
  }

  async listPastes(runKey: string): Promise<PasteEntity[]> {
    return this.pastes.find({ where: { runKey }, order: { id: 'ASC' } });
  }

  async savePaste(runKey: string, url: string, body: string): Promise<void> {
    await transaction(this.dataSource, async (manager) => {
      const pastes = manager.getRepository(PasteEntity);
      const existing = await pastes.findOne({ where: { runKey, url } });
      if (existing) {
        existing.body = body;
        await pastes.save(existing);
      } else {
        await pastes.save(pastes.create({ runKey, url, body }));
      }
      await this.openItems.hold(manager, { key: runKey });
    });
    this.live?.changed({ kind: 'document', key: runKey, document: 'paste' });
  }
}
