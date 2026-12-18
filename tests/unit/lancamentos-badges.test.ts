import { describe, expect, it } from "vitest";
import {
  ANNULLED_LABEL,
  type BadgeRow,
  deriveLancamentoBadges,
  REFUND_PAIRED_LABEL,
  REFUND_UNPAIRED_LABEL,
  TRANSFER_KPI_NOTE,
  TRANSFER_LABEL,
} from "@/app/lancamentos/_lib/badges";

function row(overrides: Partial<BadgeRow> & { id: string }): BadgeRow {
  return {
    occurredOn: "2026-12-14",
    direction: "out",
    amountCents: 11_100,
    description: "Compra",
    detail: null,
    categoryId: null,
    isRefund: false,
    refundOfId: null,
    transferId: null,
    ...overrides,
  };
}

function purchase(id: string, overrides: Partial<BadgeRow> = {}): BadgeRow {
  return row({ id, description: "99 Tecnologia", amountCents: 11_100, ...overrides });
}

function refund(
  id: string,
  refundOfId: string | null,
  overrides: Partial<BadgeRow> = {},
) {
  return row({
    id,
    direction: "in",
    amountCents: 11_100,
    description: "Devolucao Pix 99 Tecnologia Ltda",
    isRefund: true,
    refundOfId,
    ...overrides,
  });
}

describe("deriveLancamentoBadges — refunds", () => {
  it("pairs an explicit refund to its purchase, marks the purchase annulled and net zero", () => {
    const buy = purchase("buy-1");
    const rev = refund("ref-1", "buy-1", { occurredOn: "2026-12-15" });
    const badges = deriveLancamentoBadges([buy, rev]);

    const refundInfo = badges.get("ref-1");
    expect(refundInfo?.isRefund).toBe(true);
    expect(refundInfo?.refundPaired).toBe(true);
    expect(refundInfo?.refundLabel).toBe(REFUND_PAIRED_LABEL);
    expect(refundInfo?.refundPurchase).toMatchObject({
      id: "buy-1",
      description: "99 Tecnologia",
      dateLabel: "14/12",
    });
    expect(refundInfo?.refundPurchase?.label).toBe("compra: 99 Tecnologia 14/12");

    const purchaseInfo = badges.get("buy-1");
    expect(purchaseInfo?.annulled).toBe(true);
    expect(purchaseInfo?.annulledLabel).toBe(ANNULLED_LABEL);
    expect(purchaseInfo?.netCents).toBe(0);
    expect(purchaseInfo?.purchaseRefundRefs).toHaveLength(1);
    expect(purchaseInfo?.purchaseRefundRefs[0]).toMatchObject({
      id: "ref-1",
      description: "Devolucao Pix 99 Tecnologia Ltda",
      dateLabel: "15/12",
      label: "estorno de Devolucao Pix 99 Tecnologia Ltda 15/12",
    });
  });

  it("marks a refund with no purchase in the ledger as unpaired", () => {
    const rev = refund("ref-1", null, {
      description: "Christiane Cruz Pereira",
      amountCents: 18_000,
    });
    const info = deriveLancamentoBadges([rev]).get("ref-1");
    expect(info?.refundPaired).toBe(false);
    expect(info?.refundLabel).toBe(REFUND_UNPAIRED_LABEL);
    expect(info?.refundPurchase).toBeNull();
  });

  it("treats a dangling refund_of_id as unpaired", () => {
    const rev = refund("ref-1", "missing-purchase");
    const info = deriveLancamentoBadges([rev]).get("ref-1");
    expect(info?.refundPaired).toBe(false);
    expect(info?.refundLabel).toBe(REFUND_UNPAIRED_LABEL);
  });

  it("keeps a partial refund paired without annulling the purchase (net exit)", () => {
    const buy = purchase("buy-1", { amountCents: 20_000 });
    const rev = refund("ref-1", "buy-1", { amountCents: 5_000 });
    const badges = deriveLancamentoBadges([buy, rev]);
    const info = badges.get("buy-1");
    expect(info?.annulled).toBe(false);
    expect(info?.annulledLabel).toBeNull();
    expect(info?.netCents).toBe(15_000);
    expect(info?.purchaseRefundRefs).toHaveLength(1);
    expect(badges.get("ref-1")?.refundPaired).toBe(true);
  });

  it("annuls when stacked explicit refunds cover the whole purchase", () => {
    const buy = purchase("buy-1", { amountCents: 10_000 });
    const first = refund("ref-1", "buy-1", { amountCents: 4_000 });
    const second = refund("ref-2", "buy-1", { amountCents: 6_000 });
    const badges = deriveLancamentoBadges([buy, first, second]);
    const info = badges.get("buy-1");
    expect(info?.annulled).toBe(true);
    expect(info?.netCents).toBe(0);
    expect(info?.purchaseRefundRefs.map((ref) => ref.id)).toEqual(["ref-1", "ref-2"]);
  });

  it("resolves pair references from the full ledger when the counterpart is on another page", () => {
    const buy = purchase("buy-1", { occurredOn: "2026-12-01" });
    const rev = refund("ref-1", "buy-1", { occurredOn: "2026-12-15" });
    // Only the refund is visible; the purchase lives on another page.
    const badges = deriveLancamentoBadges([rev], [buy, rev]);
    const refundInfo = badges.get("ref-1");
    expect(refundInfo?.refundPaired).toBe(true);
    expect(refundInfo?.refundPurchase).toMatchObject({
      id: "buy-1",
      label: "compra: 99 Tecnologia 01/12",
    });
  });

  it("leaves plain rows without badges", () => {
    const buy = purchase("buy-1");
    const info = deriveLancamentoBadges([buy]).get("buy-1");
    expect(info).toMatchObject({
      isRefund: false,
      refundPaired: false,
      refundLabel: null,
      refundPurchase: null,
      purchaseRefundRefs: [],
      annulled: false,
      annulledLabel: null,
      netCents: null,
      isTransfer: false,
      transferLabel: null,
      transferKpiNote: null,
      transferCounterpart: null,
    });
  });
});

describe("deriveLancamentoBadges — transfers", () => {
  const outLeg = row({
    id: "leg-out",
    direction: "out",
    amountCents: 200_000,
    description: "Transfer: cdb_apply",
    transferId: "tr-1",
  });
  const inLeg = row({
    id: "leg-in",
    direction: "in",
    amountCents: 200_000,
    description: "Transfer: cdb_apply",
    transferId: "tr-1",
  });

  it("labels both legs as transfer, outside KPIs, and references the counterpart", () => {
    const badges = deriveLancamentoBadges([outLeg, inLeg]);
    for (const leg of [outLeg, inLeg]) {
      const info = badges.get(leg.id);
      expect(info?.isTransfer).toBe(true);
      expect(info?.transferLabel).toBe(TRANSFER_LABEL);
      expect(info?.transferKpiNote).toBe(TRANSFER_KPI_NOTE);
      expect(info?.annulled).toBe(false);
      expect(info?.isRefund).toBe(false);
    }
    expect(badges.get("leg-out")?.transferCounterpart).toMatchObject({
      id: "leg-in",
      label: "par: Transfer: cdb_apply 14/12",
    });
    expect(badges.get("leg-in")?.transferCounterpart?.id).toBe("leg-out");
  });

  it("resolves the counterpart from the full ledger when its leg is on another page", () => {
    const badges = deriveLancamentoBadges([outLeg], [outLeg, inLeg]);
    expect(badges.get("leg-out")?.transferCounterpart?.id).toBe("leg-in");
  });

  it("handles a lone transfer leg without crashing", () => {
    const lone = row({ id: "leg-solo", direction: "out", transferId: "tr-solo" });
    const info = deriveLancamentoBadges([lone]).get("leg-solo");
    expect(info?.isTransfer).toBe(true);
    expect(info?.transferCounterpart).toBeNull();
  });

  it("does not pair a refund with a transfer leg", () => {
    const rev = refund("ref-1", "leg-out");
    const badges = deriveLancamentoBadges([outLeg, inLeg, rev]);
    expect(badges.get("ref-1")?.refundPaired).toBe(false);
    expect(badges.get("ref-1")?.refundLabel).toBe(REFUND_UNPAIRED_LABEL);
  });
});
