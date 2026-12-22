import { and, asc, desc, eq, gt, gte, inArray, isNull, lte } from 'drizzle-orm';
import type { Db } from '../database.ts';
import { cards } from '../schema/cards.ts';
import { runs } from '../schema/runs.ts';
import { budgetHolds, costEntries, costIncidents, priceVersions } from '../schema/costs.ts';

export type BudgetHold = typeof budgetHolds.$inferSelect;
export type PriceVersion = typeof priceVersions.$inferSelect;

export function costRepository(db: Db) {
  return {
    addPrice(price: typeof priceVersions.$inferInsert) {
      return db.insert(priceVersions).values(price).onConflictDoNothing().returning().get();
    },
    price(id: string) {
      return db.select().from(priceVersions).where(eq(priceVersions.id, id)).get();
    },
    activePrice(provider: string, model: string, at: string) {
      const rate = db
        .select()
        .from(priceVersions)
        .where(
          and(
            eq(priceVersions.provider, provider),
            eq(priceVersions.model, model),
            lte(priceVersions.valid_from, at),
          ),
        )
        .orderBy(desc(priceVersions.valid_from))
        .get();
      if (!rate || (rate.valid_until && rate.valid_until <= at)) return undefined;
      const upcoming = db
        .select({ at: priceVersions.valid_from })
        .from(priceVersions)
        .where(
          and(
            eq(priceVersions.provider, provider),
            eq(priceVersions.model, model),
            gt(priceVersions.valid_from, at),
          ),
        )
        .orderBy(asc(priceVersions.valid_from))
        .get();
      return upcoming && (!rate.valid_until || upcoming.at < rate.valid_until)
        ? { ...rate, valid_until: upcoming.at }
        : rate;
    },
    prices() {
      return db
        .select()
        .from(priceVersions)
        .orderBy(
          asc(priceVersions.provider),
          asc(priceVersions.model),
          desc(priceVersions.valid_from),
        )
        .all();
    },
    hold(attempt: string) {
      return db.select().from(budgetHolds).where(eq(budgetHolds.attempt_id, attempt)).get();
    },
    addHold(hold: typeof budgetHolds.$inferInsert) {
      return db.insert(budgetHolds).values(hold).returning().get();
    },
    updateHold(
      hold: BudgetHold,
      patch: Partial<Pick<BudgetHold, 'state' | 'charged_micros' | 'expires_at'>>,
    ) {
      return db.update(budgetHolds).set(patch).where(eq(budgetHolds.id, hold.id)).returning().get();
    },
    held(projectId?: string) {
      return db
        .select()
        .from(budgetHolds)
        .where(
          and(
            inArray(budgetHolds.state, ['held', 'issued', 'uncertain']),
            projectId ? eq(budgetHolds.project_id, projectId) : undefined,
          ),
        )
        .all();
    },
    untrackedRunsSince(since: string, projectId?: string) {
      return db
        .select({ started_at: runs.started_at, usage: runs.usage })
        .from(runs)
        .innerJoin(cards, eq(cards.id, runs.card_id))
        .leftJoin(budgetHolds, eq(budgetHolds.attempt_id, runs.id))
        .where(
          and(
            gte(runs.started_at, since),
            isNull(budgetHolds.id),
            projectId ? eq(cards.project_id, projectId) : undefined,
          ),
        )
        .all();
    },
    recent(since: string, projectId?: string) {
      return db
        .select({ entry: costEntries })
        .from(costEntries)
        .innerJoin(budgetHolds, eq(costEntries.hold_id, budgetHolds.id))
        .where(
          and(
            gte(costEntries.occurred_at, since),
            projectId ? eq(budgetHolds.project_id, projectId) : undefined,
          ),
        )
        .all()
        .map(({ entry }) => entry);
    },
    receipt(hold: BudgetHold, eventId: string) {
      return db
        .select()
        .from(costEntries)
        .where(and(eq(costEntries.hold_id, hold.id), eq(costEntries.event_id, eventId)))
        .get();
    },
    addReceipt(receipt: typeof costEntries.$inferInsert) {
      return db.insert(costEntries).values(receipt).returning().get();
    },
    isProviderBlocked(provider: string) {
      return (
        db
          .select({ id: costIncidents.id })
          .from(costIncidents)
          .where(eq(costIncidents.provider, provider))
          .get() !== undefined
      );
    },
    incidents(provider: string) {
      return db.select().from(costIncidents).where(eq(costIncidents.provider, provider)).all();
    },
    addIncident(incident: typeof costIncidents.$inferInsert) {
      return db.insert(costIncidents).values(incident).onConflictDoNothing().returning().get();
    },
    listHolds(projectId: string, before: string | undefined, limit: number) {
      return db
        .select({ hold: budgetHolds, provider: priceVersions.provider, model: priceVersions.model })
        .from(budgetHolds)
        .innerJoin(priceVersions, eq(priceVersions.id, budgetHolds.price_version_id))
        .where(
          and(
            eq(budgetHolds.project_id, projectId),
            before ? gt(budgetHolds.id, before) : undefined,
          ),
        )
        .orderBy(asc(budgetHolds.id))
        .limit(limit)
        .all();
    },
    expired(at: string) {
      return db
        .select()
        .from(budgetHolds)
        .where(and(inArray(budgetHolds.state, ['held', 'issued']), lte(budgetHolds.expires_at, at)))
        .all();
    },
  };
}
