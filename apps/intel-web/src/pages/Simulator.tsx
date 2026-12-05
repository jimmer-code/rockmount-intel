import type { ReactNode } from 'react';
import { useOverlay, useSnapshots } from '../app/data.tsx';
import { useLocation } from '../app/router.tsx';
import type { BrazilUfCode } from '../data/contract.ts';
import { simulatorPrefill } from '../data/merge.ts';
import { fmtBrl, fmtCny, fmtNumber, fmtPct } from '../domain/format.ts';
import { computeDifalPct, REMESSA_CONFORME_ICMS_PCT, STATE_INTERNAL_ICMS_PCT } from '../domain/reference.ts';
import {
  AMAZON_FULFILLMENT_WEIGHT_TIERS,
  compareChannels,
  computeKitComparison,
  computeOrderEconomics,
  detectPriceCliffs,
  ML_FREE_SHIPPING_WEIGHT_TIERS,
  resolvePlatformFee,
  SALES_CHANNELS,
  SIMPLES_ANEXO_I_BRACKETS,
  TIKTOK_AFFILIATE_PRESETS,
  type AmazonWeightTierKey,
  type KitComparisonRow,
  type MlWeightTierKey,
  type OrderCostStack,
  type OrderEconomicsInput,
  type OrderEconomicsResult,
  type PriceCliffAlert,
  type SalesChannel,
  type SimplesBracketKey,
} from '../domain/unitEconomics.ts';
import { useI18n, type I18nKey, type Locale, type Translate } from '../i18n/index.tsx';
import { Bar } from '../ui/primitives.tsx';
import { TermTip } from '../ui/TermTip.tsx';
import { useSimulatorState } from '../app/simulatorState.tsx';
import {
  buildOrderInput,
  CHANNEL_NAME,
  channelFeeOptions,
  PRESETS,
  resolveCnyBrl,
  resolveFx,
  TAX_KINDS,
  type PresetId,
  type SimState,
  type TaxKind,
} from './simulator/model.ts';

type Patch = (patch: Partial<SimState>) => void;

const PRESET_LABEL: Record<PresetId, I18nKey> = {
  cn_shopee_49: 'preset.cn_shopee_49',
  cn_tiktok_69: 'preset.cn_tiktok_69',
  cn_ml_99: 'preset.cn_ml_99',
  br_shopee_49: 'preset.br_shopee_49',
  br_ml_79: 'preset.br_ml_79',
  br_tiktok_69: 'preset.br_tiktok_69',
};

const TAX_LABEL: Record<TaxKind, I18nKey> = {
  local_simples: 'tax.simples',
  local_lucro_presumido: 'tax.presumido',
  local_lucro_real: 'tax.real',
  remessa_conforme: 'tax.remessa',
};

const STACK_ROWS: ReadonlyArray<{ key: keyof OrderCostStack; label: I18nKey; tone: number }> = [
  { key: 'goodsBrl', label: 'stack.goods', tone: 1 },
  { key: 'firstMileBrl', label: 'stack.firstMile', tone: 2 },
  { key: 'lastMileBrl', label: 'stack.lastMile', tone: 4 },
  { key: 'taxBrl', label: 'stack.tax', tone: 3 },
  { key: 'platformFeeBrl', label: 'stack.platformFee', tone: 5 },
  { key: 'affiliateFeeBrl', label: 'stack.affiliate', tone: 7 },
  { key: 'adSpendBrl', label: 'stack.ads', tone: 8 },
  { key: 'vetFxLossBrl', label: 'stack.vet', tone: 9 },
  { key: 'returnsLossBrl', label: 'stack.returns', tone: 6 },
  { key: 'capitalCostBrl', label: 'stack.capital', tone: 9 },
];

const UFS = Object.keys(STATE_INTERNAL_ICMS_PCT).sort() as BrazilUfCode[];

// ---------- small inputs ----------

function NumField({
  id,
  label,
  unit,
  value,
  step = 0.5,
  max,
  tip,
  hint,
  onChange,
}: {
  id: string;
  label: string;
  unit: string;
  value: number;
  step?: number;
  max?: number;
  tip?: ReactNode;
  hint?: ReactNode;
  onChange: (value: number) => void;
}) {
  return (
    <div className="sim-field">
      <span className="sim-field__label">
        <label htmlFor={id}>{label}</label>
        {tip}
      </span>
      <span className="sim-field__input">
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={0}
          max={max}
          step={step}
          value={Number.isFinite(value) ? value : ''}
          onChange={event => {
            const next = Number(event.target.value);
            onChange(Number.isFinite(next) ? Math.max(0, max === undefined ? next : Math.min(max, next)) : 0);
          }}
        />
        <span className="sim-field__unit">{unit}</span>
      </span>
      {hint ? <span className="sim-field__hint">{hint}</span> : null}
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: ReactNode }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="sim-seg" role="radiogroup" aria-label={label}>
      {options.map(o => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const AFFILIATE_PRESET_LABEL: Record<(typeof TIKTOK_AFFILIATE_PRESETS)[number], I18nKey> = {
  0: 'affiliate.organic',
  12: 'affiliate.public',
  20: 'affiliate.top',
};

function AffiliatePresetPills({ state, set, compact = false }: { state: SimState; set: Patch; compact?: boolean }) {
  const { t } = useI18n();
  return (
    <div className={`sim-affpresets${compact ? ' sim-affpresets--compact' : ''}`} role="group" aria-label={t('in.affiliateQuick')}>
      {TIKTOK_AFFILIATE_PRESETS.map(pct => (
        <button key={pct} type="button" aria-pressed={state.affiliateCommissionPct === pct} onClick={() => set({ affiliateCommissionPct: pct })}>
          {t(AFFILIATE_PRESET_LABEL[pct])}
        </button>
      ))}
    </div>
  );
}

function UfSelect({ id, label, value, hint, onChange }: { id: string; label: string; value: BrazilUfCode; hint: (uf: BrazilUfCode) => string; onChange: (uf: BrazilUfCode) => void }) {
  return (
    <div className="sim-field">
      <span className="sim-field__label">
        <label htmlFor={id}>{label}</label>
      </span>
      <span className="sim-field__input">
        <select id={id} value={value} onChange={event => onChange(event.target.value as BrazilUfCode)}>
          {UFS.map(uf => (
            <option key={uf} value={uf}>
              {uf} · {hint(uf)}
            </option>
          ))}
        </select>
      </span>
    </div>
  );
}

// ---------- inputs ----------

function feeText(channel: SalesChannel, state: SimState, locale: Locale, t: Translate): string {
  const fee = resolvePlatformFee(channel, state.sellingPriceBrl, channelFeeOptions(state));
  let text = `${fmtNumber(fee.commissionPct, fee.commissionPct % 1 ? 1 : 0, locale)}% + ${fmtBrl(fee.fixedFeeBrl, 2, locale)}`;
  if (fee.shippingProgramFeeBrl > 0) text += ` + ${t('fee.sfp', { amount: fmtBrl(fee.shippingProgramFeeBrl, 2, locale) })}`;
  if (fee.mlFreeShippingSurchargeBrl > 0) text += ` + ${t('fee.mlFreight', { amount: fmtBrl(fee.mlFreeShippingSurchargeBrl, 2, locale) })}`;
  else if (fee.platformFulfillmentFreightBrl > 0) text += ` + ${t('fee.platformFreight', { amount: fmtBrl(fee.platformFulfillmentFreightBrl, 2, locale) })}`;
  return text;
}

function PriceAndChannel({ state, set }: { state: SimState; set: Patch }) {
  const { locale, t } = useI18n();
  const max = Math.max(200, Math.ceil(state.sellingPriceBrl * 1.5));
  return (
    <fieldset className="sim-group">
      <legend>{t('in.priceChannel')}</legend>
      <div className="sim-price">
        <label htmlFor="sim-price">{t('in.price')}</label>
        <span className="sim-price__input">
          <span aria-hidden="true">R$</span>
          <input
            id="sim-price"
            type="number"
            inputMode="decimal"
            min={0}
            step={0.1}
            value={state.sellingPriceBrl}
            onChange={event => set({ sellingPriceBrl: Math.max(0, Number(event.target.value) || 0) })}
          />
        </span>
        <input
          className="sim-price__range"
          type="range"
          min={1}
          max={max}
          step={0.1}
          value={state.sellingPriceBrl}
          aria-label={t('in.price')}
          onChange={event => set({ sellingPriceBrl: Number(event.target.value) })}
        />
      </div>
      <div className="sim-channels" role="radiogroup" aria-label={t('in.channel')}>
        {SALES_CHANNELS.map(channel => (
          <button key={channel} type="button" role="radio" aria-checked={state.channel === channel} onClick={() => set({ channel })}>
            <b>{CHANNEL_NAME[channel]}</b>
            <span className="num">{feeText(channel, state, locale, t)}</span>
          </button>
        ))}
      </div>
      <ChannelOptions state={state} set={set} />
    </fieldset>
  );
}

function ChannelOptions({ state, set }: { state: SimState; set: Patch }) {
  const { locale, t } = useI18n();
  if (state.channel === 'tiktok_shop_br') {
    return (
      <div className="sim-sub">
        <AffiliatePresetPills state={state} set={set} />
        <NumField
          id="sim-affiliate"
          label={t('in.affiliate')}
          unit="%"
          value={state.affiliateCommissionPct}
          max={60}
          onChange={v => set({ affiliateCommissionPct: v })}
        />
        <label className="sim-check">
          <input type="checkbox" checked={state.tiktokShippingProgram} onChange={event => set({ tiktokShippingProgram: event.target.checked })} />
          <span>{t('in.sfp')}</span>
          <TermTip term="Shipping Fee Program">{t('tip.sfp')}</TermTip>
        </label>
      </div>
    );
  }
  if (state.channel === 'mercadolivre') {
    const tierSurcharge = ML_FREE_SHIPPING_WEIGHT_TIERS[state.mlWeightTier].surchargeBrl;
    return (
      <div className="sim-sub">
        <Segmented
          label={t('in.mlPlan')}
          value={state.mlPlan}
          options={[
            { value: 'classico', label: t('in.mlClassico') },
            { value: 'premium', label: t('in.mlPremium') },
          ]}
          onChange={mlPlan => set({ mlPlan })}
        />
        <Segmented
          label={t('in.mlFulfillment')}
          value={state.mlFulfillment}
          options={[
            { value: 'full', label: t('in.mlFull') },
            { value: 'flex', label: t('in.mlFlex') },
          ]}
          onChange={mlFulfillment => set({ mlFulfillment })}
        />
        <div className="sim-field">
          <span className="sim-field__label">
            <label htmlFor="sim-ml-tier">{t('in.mlTier')}</label>
          </span>
          <span className="sim-field__input">
            <select
              id="sim-ml-tier"
              value={state.mlWeightTier}
              onChange={event => set({ mlWeightTier: event.target.value as MlWeightTierKey, mlSurchargeBrl: null })}
            >
              {(Object.keys(ML_FREE_SHIPPING_WEIGHT_TIERS) as MlWeightTierKey[]).map(key => {
                const tier = ML_FREE_SHIPPING_WEIGHT_TIERS[key];
                return (
                  <option key={key} value={key}>
                    {locale === 'pt-BR' ? tier.labelPt : tier.labelZh}
                    {` · <R$79 ${fmtBrl(tier.under79EnviosBrl, 2, locale)} / ≥R$79 ${fmtBrl(tier.surchargeBrl, 2, locale)}`}
                  </option>
                );
              })}
            </select>
          </span>
        </div>
        <NumField
          id="sim-ml-surcharge"
          label={t('in.mlSurcharge')}
          unit="R$"
          value={state.mlSurchargeBrl ?? tierSurcharge}
          step={0.1}
          onChange={v => set({ mlSurchargeBrl: v })}
        />
      </div>
    );
  }
  if (state.channel === 'amazon_br') {
    const tier = AMAZON_FULFILLMENT_WEIGHT_TIERS[state.amazonWeightTier];
    const tierUnder = state.amazonFulfillment === 'dba' ? tier.dbaUnder79Brl : tier.fbaUnder79Brl;
    const tierGte = state.amazonFulfillment === 'dba' ? tier.dbaGte79Brl : tier.fbaGte79Brl;
    return (
      <div className="sim-sub">
        <Segmented
          label={t('in.amazonFulfillment')}
          value={state.amazonFulfillment}
          options={[
            { value: 'fba', label: t('in.amazonFba') },
            { value: 'dba', label: t('in.amazonDba') },
            { value: 'self', label: t('in.amazonSelf') },
          ]}
          onChange={amazonFulfillment => set({ amazonFulfillment })}
        />
        <div className="sim-field">
          <span className="sim-field__label">
            <label htmlFor="sim-amazon-tier">{t('in.amazonTier')}</label>
          </span>
          <span className="sim-field__input">
            <select
              id="sim-amazon-tier"
              value={state.amazonWeightTier}
              disabled={state.amazonFulfillment === 'self'}
              onChange={event => set({ amazonWeightTier: event.target.value as AmazonWeightTierKey })}
            >
              {(Object.keys(AMAZON_FULFILLMENT_WEIGHT_TIERS) as AmazonWeightTierKey[]).map(key => {
                const option = AMAZON_FULFILLMENT_WEIGHT_TIERS[key];
                const under = state.amazonFulfillment === 'dba' ? option.dbaUnder79Brl : option.fbaUnder79Brl;
                const gte = state.amazonFulfillment === 'dba' ? option.dbaGte79Brl : option.fbaGte79Brl;
                return (
                  <option key={key} value={key}>
                    {locale === 'pt-BR' ? option.labelPt : option.labelZh}
                    {` · <R$79 ${fmtBrl(under, 2, locale)} / ≥R$79 ${fmtBrl(gte, 2, locale)}`}
                  </option>
                );
              })}
            </select>
          </span>
        </div>
        {state.amazonFulfillment !== 'self' ? (
          <p className="sim-note num">{`<R$79 ${fmtBrl(tierUnder, 2, locale)} · ≥R$79 ${fmtBrl(tierGte, 2, locale)}`}</p>
        ) : null}
        <Segmented
          label={t('in.amazonPlan')}
          value={state.amazonPlan}
          options={[
            { value: 'professional', label: t('in.amazonPro') },
            { value: 'individual', label: t('in.amazonIndividual') },
          ]}
          onChange={amazonPlan => set({ amazonPlan })}
        />
        <div className="sim-field sim-field--range">
          <span className="sim-field__label">
            <label htmlFor="sim-amazon-commission">{t('in.amazonCommission')}</label>
            <span className="num">{fmtPct(state.amazonCommissionPct, 1, locale)}</span>
          </span>
          <input
            id="sim-amazon-commission"
            type="range"
            min={8}
            max={20}
            step={0.5}
            value={state.amazonCommissionPct}
            onChange={event => set({ amazonCommissionPct: Number(event.target.value) })}
          />
        </div>
      </div>
    );
  }
  return null;
}

function CostFields({ state, set, cnyBrl }: { state: SimState; set: Patch; cnyBrl: number | null }) {
  const { locale, t } = useI18n();
  const landedRmb = state.purchaseCostRmb + state.firstMileRmb;
  const platformFee = resolvePlatformFee(state.channel, state.sellingPriceBrl, channelFeeOptions(state));
  const lastMileHint = platformFee.usesPlatformFulfillmentFreight ? t('in.lastMileMutex') : undefined;
  return (
    <fieldset className="sim-group">
      <legend>{t('in.costs')}</legend>
      {state.mode === 'cn_crossborder' ? (
        <>
          <NumField id="sim-purchase" label={t('in.purchase')} unit="¥" value={state.purchaseCostRmb} onChange={v => set({ purchaseCostRmb: v })} />
          <NumField id="sim-first-mile" label={t('in.firstMile')} unit="¥" value={state.firstMileRmb} onChange={v => set({ firstMileRmb: v })} />
          <NumField id="sim-last-mile" label={t('in.lastMile')} unit="R$" value={state.lastMileBrl} hint={lastMileHint} onChange={v => set({ lastMileBrl: v })} />
          <NumField
            id="sim-vet"
            label={t('in.vet')}
            unit="%"
            step={0.1}
            max={20}
            value={state.vetSpreadPct}
            tip={<TermTip term="VET">{t('tip.vet')}</TermTip>}
            onChange={v => set({ vetSpreadPct: v })}
          />
          <p className="sim-note num">
            {t('in.landedNote', { cny: fmtCny(landedRmb, 2, locale), brl: fmtBrl(cnyBrl === null ? null : landedRmb * cnyBrl, 2, locale) })}
          </p>
        </>
      ) : (
        <>
          <NumField id="sim-local-cost" label={t('in.localCost')} unit="R$" value={state.localCostBrl} onChange={v => set({ localCostBrl: v })} />
          <NumField id="sim-last-mile" label={t('in.lastMile')} unit="R$" value={state.lastMileBrl} hint={lastMileHint} onChange={v => set({ lastMileBrl: v })} />
        </>
      )}
    </fieldset>
  );
}

function InterstateTaxFields({ state, set, idPrefix }: { state: SimState; set: Patch; idPrefix: string }) {
  const { locale, t } = useI18n();
  const difal = computeDifalPct(state.originUf, state.destUf, state.goodsOrigin);
  return (
    <>
      <UfSelect id={`${idPrefix}-origin-uf`} label={t('in.originUf')} value={state.originUf} hint={uf => `ICMS ${fmtPct(STATE_INTERNAL_ICMS_PCT[uf], 1, locale)}`} onChange={originUf => set({ originUf })} />
      <UfSelect id={`${idPrefix}-dest-uf`} label={t('in.destUf')} value={state.destUf} hint={uf => `ICMS ${fmtPct(STATE_INTERNAL_ICMS_PCT[uf], 1, locale)}`} onChange={destUf => set({ destUf })} />
      <Segmented
        label={t('in.goodsOrigin')}
        value={state.goodsOrigin}
        options={[
          { value: 'imported', label: t('in.goodsImported') },
          { value: 'domestic', label: t('in.goodsDomestic') },
        ]}
        onChange={goodsOrigin => set({ goodsOrigin })}
      />
      <p className="sim-note">
        {t('in.difalNow', { pct: fmtPct(difal, 1, locale) })}
        <TermTip term="DIFAL">{t('tip.difal', { pct: fmtPct(difal, 1, locale) })}</TermTip>
      </p>
    </>
  );
}

function TaxFields({ state, set }: { state: SimState; set: Patch }) {
  const { locale, t } = useI18n();
  const proActive = state.taxKind === 'local_lucro_real' || state.simplesBracket !== null || state.icmsStPct > 0 || state.capitalCostPct > 0;
  const bracketEntries = Object.entries(SIMPLES_ANEXO_I_BRACKETS) as Array<[SimplesBracketKey, (typeof SIMPLES_ANEXO_I_BRACKETS)[SimplesBracketKey]]>;
  return (
    <fieldset className="sim-group">
      <legend>{t('in.tax')}</legend>
      <div className="sim-pills" role="radiogroup" aria-label={t('in.tax')}>
        {TAX_KINDS[state.mode].map(kind => (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={state.taxKind === kind}
            onClick={() => set(kind === 'remessa_conforme' ? { taxKind: kind, channel: 'shopee_br' } : { taxKind: kind })}
          >
            {t(TAX_LABEL[kind])}
          </button>
        ))}
      </div>
      {state.taxKind === 'local_simples' ? (
        <div className="sim-field sim-field--range">
          <span className="sim-field__label">
            <label htmlFor="sim-simples">{t('in.simplesRate')}</label>
            <TermTip term="Simples Nacional">{t('tip.simples')}</TermTip>
            <span className="num">{fmtPct(state.simplesRatePct, 1, locale)}</span>
          </span>
          <input
            id="sim-simples"
            type="range"
            min={4}
            max={19}
            step={0.5}
            value={state.simplesRatePct}
            onChange={event => set({ simplesRatePct: Number(event.target.value), simplesBracket: null })}
          />
        </div>
      ) : null}
      {state.taxKind === 'local_lucro_presumido' ? <InterstateTaxFields state={state} set={set} idPrefix="sim" /> : null}
      {state.taxKind === 'remessa_conforme' ? (
        <>
          <UfSelect
            id="sim-remessa-uf"
            label={t('in.destUf')}
            value={state.destUf}
            hint={uf => `ICMS ${fmtPct(REMESSA_CONFORME_ICMS_PCT[uf], 0, locale)}`}
            onChange={destUf => set({ destUf })}
          />
          <NumField
            id="sim-buyer-shipping"
            label={t('in.buyerShipping')}
            unit="R$"
            value={state.remessaBuyerShippingBrl}
            onChange={v => set({ remessaBuyerShippingBrl: v })}
          />
          <Segmented
            label={t('in.priceBasis')}
            value={state.remessaPriceBasis}
            options={[
              { value: 'tax_exclusive', label: t('in.taxExclusive') },
              { value: 'tax_inclusive', label: t('in.taxInclusive') },
            ]}
            onChange={remessaPriceBasis => set({ remessaPriceBasis })}
          />
          <p className="sim-note">
            {t('in.remessaIcms', { pct: fmtPct(REMESSA_CONFORME_ICMS_PCT[state.destUf], 0, locale) })}
            <TermTip term="ICMS por dentro">{t('tip.icmsPorDentro')}</TermTip>
          </p>
        </>
      ) : null}

      <details className="sim-group sim-pro-tax">
        <summary>
          {t('pro.title')}
          {proActive ? <span className="sim-badge">{t('pro.active')}</span> : null}
        </summary>
        <div className="sim-pro-tax__section">
          <h3>{t('pro.simplesTitle')}</h3>
          <div className="sim-pills sim-pills--compact" role="group" aria-label={t('pro.simplesTitle')}>
            {bracketEntries.map(([key, bracket]) => (
              <button
                key={key}
                type="button"
                aria-pressed={state.simplesBracket === key}
                onClick={() => set({ taxKind: 'local_simples', simplesRatePct: bracket.effectiveRatePct, simplesBracket: key })}
              >
                {locale === 'pt-BR' ? bracket.labelPt : bracket.labelZh} · {fmtPct(bracket.effectiveRatePct, 1, locale)}
              </button>
            ))}
          </div>
          <p className="sim-note">{t('pro.simplesHint')}</p>
        </div>

        <div className="sim-pro-tax__section">
          <h3>{t('pro.lucroRealTitle')}</h3>
          <p className="sim-note">{t('pro.lucroRealHint')}</p>
          <button
            type="button"
            className={state.taxKind === 'local_lucro_real' ? 'btn btn--solid' : 'btn'}
            aria-pressed={state.taxKind === 'local_lucro_real'}
            onClick={() => set(state.taxKind === 'local_lucro_real' ? { taxKind: 'local_simples' } : { taxKind: 'local_lucro_real' })}
          >
            {state.taxKind === 'local_lucro_real' ? t('pro.lucroRealOff') : t('pro.lucroRealOn')}
          </button>
          {state.taxKind === 'local_lucro_real' ? <InterstateTaxFields state={state} set={set} idPrefix="sim-real" /> : null}
        </div>

        <div className="sim-pro-tax__section sim-pro-tax__grid">
          <NumField id="sim-icms-st" label={t('pro.icmsSt')} unit="%" step={0.1} max={30} value={state.icmsStPct} onChange={v => set({ icmsStPct: v })} />
          <NumField id="sim-capital-cost" label={t('pro.capitalCost')} unit="%" step={0.1} max={100} value={state.capitalCostPct} onChange={v => set({ capitalCostPct: v })} />
          <p className="sim-note">{t('pro.capitalHint')}</p>
        </div>
        <p className="sim-note sim-pro-tax__reform">{t('pro.reform')}</p>
      </details>
    </fieldset>
  );
}

function AdsFields({ state, set }: { state: SimState; set: Patch }) {
  const { t } = useI18n();
  return (
    <fieldset className="sim-group">
      <legend>{t('in.adsReturns')}</legend>
      <NumField id="sim-acos" label={t('in.acos')} unit="%" max={100} value={state.acosPct} onChange={v => set({ acosPct: v })} />
      <NumField id="sim-returns" label={t('in.returnRate')} unit="%" max={99} value={state.returnRatePct} onChange={v => set({ returnRatePct: v })} />
      <NumField id="sim-reverse" label={t('in.reverseShipping')} unit="R$" value={state.reverseShippingCostBrl} onChange={v => set({ reverseShippingCostBrl: v })} />
    </fieldset>
  );
}

function PrivatePrefill({ state, set, cnyBrl }: { state: SimState; set: Patch; cnyBrl: number | null }) {
  const { overlay } = useOverlay();
  const { params } = useLocation();
  const { t } = useI18n();
  const firstConceptKey = overlay?.skuEconomics.find(row => row.conceptKey)?.conceptKey ?? '';
  const conceptKey = params.get('c') ?? firstConceptKey;
  const prefill = simulatorPrefill(conceptKey, overlay);
  if (!prefill) return null;
  return (
    <div className="prefill">
      <span>
        {t('ref.private')} · <b>{prefill.source.tenantLabel}</b>
      </span>
      <button
        type="button"
        className="btn btn--solid"
        onClick={() =>
          set({
            ...(state.mode === 'cn_crossborder'
              ? { purchaseCostRmb: prefill.purchaseCostRmb, firstMileRmb: 0 }
              : cnyBrl !== null
                ? { localCostBrl: Math.round(prefill.purchaseCostRmb * cnyBrl * 100) / 100 }
                : {}),
            returnRatePct: prefill.returnRatePct,
            affiliateCommissionPct: prefill.affiliateCommissionPct,
          })
        }
      >
        {t('ref.apply')}
      </button>
    </div>
  );
}

// ---------- results ----------

const HEALTH_KEY = { healthy: 'hero.healthy', thin: 'hero.thin', loss: 'hero.loss' } as const satisfies Record<OrderEconomicsResult['health'], I18nKey>;

function Kpi({ label, value, tone, sub }: { label: ReactNode; value: string; tone?: string; sub?: ReactNode }) {
  return (
    <div className={`sim-kpi ${tone ? `sim-kpi--${tone}` : ''}`}>
      <span className="sim-kpi__label">{label}</span>
      <span className="sim-kpi__value fig">{value}</span>
      {sub ? <span className="sim-kpi__sub">{sub}</span> : null}
    </div>
  );
}

function HeroVerdict({ result }: { result: OrderEconomicsResult }) {
  const { locale, t } = useI18n();
  const tax = result.taxBreakdown;
  const showBuyer = tax.kind === 'remessa_conforme' && tax.priceBasis === 'tax_exclusive';
  return (
    <section className={`sim-hero sim-hero--${result.health}`} aria-label={t('hero.title')}>
      <div className="sim-hero__tiles">
        <Kpi label={t('hero.netProfit')} value={fmtBrl(result.netProfitBrl, 2, locale)} tone={result.health} sub={t(HEALTH_KEY[result.health])} />
        <Kpi label={t('hero.netMargin')} value={fmtPct(result.netMarginPct, 2, locale)} />
        <Kpi
          label={
            <>
              {t('hero.roas')}
              <TermTip term={t('hero.roas')}>{t('tip.roas')}</TermTip>
            </>
          }
          value={result.breakEvenRoas === null ? '—' : fmtNumber(result.breakEvenRoas, 2, locale)}
        />
        <Kpi label={t('hero.cpa')} value={fmtBrl(result.maxCpaBrl, 2, locale)} />
      </div>
      <dl className="sim-hero__line">
        <div>
          <dt>{t('hero.breakEven')}</dt>
          <dd className="num">{fmtBrl(result.breakEvenPriceBrl, 2, locale)}</dd>
        </div>
        <div>
          <dt>{t('hero.totalCost')}</dt>
          <dd className="num">{fmtBrl(result.totalCostBrl, 2, locale)}</dd>
        </div>
        {showBuyer ? (
          <>
            <div>
              <dt>{t('hero.buyerCheckout')}</dt>
              <dd className="num">{fmtBrl(tax.buyerCheckoutTotalBrl, 2, locale)}</dd>
            </div>
            <div>
              <dt>{t('hero.remessaTax')}</dt>
              <dd className="num">{fmtBrl(tax.remessaTaxBrl, 2, locale)}</dd>
            </div>
          </>
        ) : null}
      </dl>
    </section>
  );
}

function cliffReason(alert: PriceCliffAlert): I18nKey {
  const at = Math.round(alert.cliffPriceBrl * 100) / 100;
  if (alert.channel === 'mercadolivre' && at === 79) return 'cliff.reason.ml';
  if (alert.channel === 'amazon_br' && at === 79) return 'cliff.reason.amazon';
  if (alert.channel === 'shopee_br' && [80, 100, 200].includes(at)) return 'cliff.reason.shopee';
  if (alert.channel === 'tiktok_shop_br' && at === 50) return 'cliff.reason.tiktok';
  if (alert.channel === 'tiktok_shop_br') return 'cliff.reason.sfp';
  return 'cliff.reason.remessa';
}

function CliffAlerts({ alerts, onPrice }: { alerts: readonly PriceCliffAlert[]; onPrice: (price: number) => void }) {
  const { locale, t } = useI18n();
  const brl = (v: number) => fmtBrl(v, 2, locale);
  return (
    <>
      {alerts.map(a =>
        a.severity === 'in_dead_zone' ? (
          <div key={`dead-${a.cliffPriceBrl}`} className="sim-cliff sim-cliff--dead" role="alert">
            <b className="sim-cliff__title">{t('cliff.dead.title', { cliff: brl(a.cliffPriceBrl) })}</b>
            <p>
              {t(cliffReason(a))}{' '}
              {t('cliff.dead.body', {
                price: brl(a.currentPriceBrl),
                below: brl(a.recommendedPriceBrl),
                loss: brl(a.profitDeltaBrl),
                escape: brl(a.escapePriceBrl),
              })}
            </p>
            <div className="sim-cliff__actions">
              <button type="button" className="btn btn--alert" onClick={() => onPrice(a.recommendedPriceBrl)}>
                {t('cliff.adjust', { price: brl(a.recommendedPriceBrl) })}
              </button>
              <button type="button" className="btn" onClick={() => onPrice(a.escapePriceBrl)}>
                {t('cliff.escape', { price: brl(a.escapePriceBrl) })}
              </button>
            </div>
          </div>
        ) : (
          <div key={`near-${a.cliffPriceBrl}`} className="sim-cliff sim-cliff--near" role="status">
            <b className="sim-cliff__title">{t('cliff.near.title', { cliff: brl(a.cliffPriceBrl) })}</b>
            <p>
              {t(cliffReason(a))}{' '}
              {t('cliff.near.body', {
                gap: brl(a.cliffPriceBrl - a.currentPriceBrl),
                cliff: brl(a.cliffPriceBrl),
                escape: brl(a.escapePriceBrl),
              })}
            </p>
          </div>
        ),
      )}
    </>
  );
}

function ChannelCompare({ rows, state, set }: { rows: readonly OrderEconomicsResult[]; state: SimState; set: Patch }) {
  const { locale, t } = useI18n();
  const remessa = state.taxKind === 'remessa_conforme';
  const max = Math.max(...rows.map(r => Math.abs(r.netProfitBrl)), 0.01);
  return (
    <section className="panel sim-compare">
      <header className="panel__head">
        <h2>{t('cmp.title', { price: fmtBrl(state.sellingPriceBrl, 2, locale) })}</h2>
        <AffiliatePresetPills state={state} set={set} compact />
      </header>
      <div className="table-scroll" role="region" aria-label={t('cmp.title', { price: fmtBrl(state.sellingPriceBrl, 2, locale) })} tabIndex={0}>
        <table className="data-table channels">
          <thead>
            <tr>
              <th>{t('cmp.channel')}</th>
              <th className="r">{t('cmp.fee')}</th>
              <th className="r">{t('cmp.net')}</th>
              <th className="channels__bar" aria-hidden="true" />
              <th className="r">{t('cmp.margin')}</th>
              <th className="r">{t('cmp.roas')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const blocked = remessa && !r.channelSupportsRemessa;
              return (
                <tr key={r.channel} data-active={state.channel === r.channel} onClick={() => set({ channel: r.channel })}>
                  <td>
                    <button type="button" className="link-btn" aria-pressed={state.channel === r.channel}>
                      {CHANNEL_NAME[r.channel]}
                    </button>
                    {r.channel === 'tiktok_shop_br' ? (
                      <span className="sim-affbadge">
                        {state.affiliateCommissionPct === 0
                          ? t('cmp.affiliateOrganicBadge')
                          : t('cmp.affiliateCreatorBadge', { pct: fmtPct(state.affiliateCommissionPct, 0, locale) })}
                      </span>
                    ) : null}
                  </td>
                  <td className="r num">{feeText(r.channel, state, locale, t)}</td>
                  {blocked ? (
                    <td colSpan={4} className="r">
                      <span className="sim-badge">{t('cmp.needsCnpj')}</span>
                    </td>
                  ) : (
                    <>
                      <td className={`r num ${r.netProfitBrl > 0 ? 'sim-pos' : 'sim-neg'}`}>{fmtBrl(r.netProfitBrl, 2, locale)}</td>
                      <td className="channels__bar">
                        <Bar value={Math.abs(r.netProfitBrl)} max={max} tone={r.netProfitBrl > 0 ? 'ink' : 'accent'} />
                      </td>
                      <td className="r num">{fmtPct(r.netMarginPct, 1, locale)}</td>
                      <td className="r num">{r.breakEvenRoas === null ? '—' : fmtNumber(r.breakEvenRoas, 2, locale)}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="sim-note">{state.affiliateCommissionPct > 0 ? t('cmp.affiliateNote', { pct: fmtPct(state.affiliateCommissionPct, 1, locale) }) : t('cmp.clickNote')}</p>
    </section>
  );
}

function KitMetric({ label, value, tone }: { label: string; value: string; tone?: 'pos' | 'neg' }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={tone === 'pos' ? 'sim-pos' : tone === 'neg' ? 'sim-neg' : undefined}>{value}</dd>
    </div>
  );
}

function KitCard({ row, locale, t }: { row: KitComparisonRow; locale: Locale; t: Translate }) {
  const metrics = [
    { label: t('kit.net'), value: fmtBrl(row.netProfitBrl, 2, locale), tone: row.netProfitBrl > 0 ? 'pos' as const : 'neg' as const },
    { label: t('kit.perUnit'), value: fmtBrl(row.profitPerUnitBrl, 2, locale), tone: row.profitPerUnitBrl > 0 ? 'pos' as const : 'neg' as const },
    { label: t('kit.margin'), value: fmtPct(row.netMarginPct, 1, locale) },
    { label: t('kit.cpa'), value: fmtBrl(row.maxCpaBrl, 2, locale) },
    { label: t('kit.fixed'), value: fmtBrl(row.fixedFeePerUnitBrl, 2, locale) },
    { label: t('kit.freight'), value: fmtBrl(row.lastMilePerUnitBrl, 2, locale) },
  ];
  return (
    <article className={`kit-card kit-card--${row.health}`}>
      <header>
        <h3>{t('kit.units', { count: row.units })}</h3>
        {row.cliffAlert ? (
          <span className="sim-badge kit-card__warn">{t('kit.cliff', { count: row.units, cliff: fmtBrl(row.cliffAlert.cliffPriceBrl, 2, locale) })}</span>
        ) : null}
      </header>
      <div className="kit-card__price num">{fmtBrl(row.kitPriceBrl, 2, locale)}</div>
      <span className="kit-card__price-label">{t('kit.price')}</span>
      <dl>
        {metrics.map(metric => <KitMetric key={metric.label} label={metric.label} value={metric.value} tone={metric.tone} />)}
      </dl>
    </article>
  );
}

function KitCompare({ input, state, set }: { input: OrderEconomicsInput; state: SimState; set: Patch }) {
  const { locale, t } = useI18n();
  const rows = computeKitComparison(state.channel, input, { bundleDiscountPct: state.kitDiscountPct });
  if (rows.length === 0) return null;
  const discounts = [
    { value: 0, label: t('kit.discount0') },
    { value: 5, label: t('kit.discount5') },
    { value: 10, label: t('kit.discount10') },
  ];
  return (
    <section className="panel kit-compare">
      <header className="panel__head">
        <h2>{t('kit.title')}</h2>
        <div className="sim-affpresets sim-affpresets--compact" role="group" aria-label={t('kit.discount')}>
          {discounts.map(option => (
            <button key={option.value} type="button" aria-pressed={state.kitDiscountPct === option.value} onClick={() => set({ kitDiscountPct: option.value })}>
              {option.label}
            </button>
          ))}
        </div>
      </header>
      <div className="kit-grid">
        {rows.map(row => <KitCard key={row.units} row={row} locale={locale} t={t} />)}
      </div>
    </section>
  );
}

function CostStack({ result }: { result: OrderEconomicsResult }) {
  const { locale, t } = useI18n();
  const price = result.sellingPriceBrl;
  const rows = STACK_ROWS.filter(r => Math.abs(result.costStack[r.key]) >= 0.005);
  const profit = result.netProfitBrl;
  const scale = Math.max(price, result.totalCostBrl) || 1;
  const share = (value: number) => (price > 0 ? (value / price) * 100 : null);
  return (
    <section className="panel sim-stack">
      <header className="panel__head">
        <h2>{t('stack.title', { price: fmtBrl(price, 2, locale) })}</h2>
        <span className="panel__meta num">{t('stack.realized', { amount: fmtBrl(result.realizedRevenueBrl, 2, locale) })}</span>
      </header>
      <div className="stack__bar" role="img" aria-label={t('stack.title', { price: fmtBrl(price, 2, locale) })}>
        {rows.map(r =>
          result.costStack[r.key] > 0 ? (
            <span key={r.key} className={`stack__seg tone-${r.tone}`} style={{ width: `${(result.costStack[r.key] / scale) * 100}%` }} />
          ) : null,
        )}
        {profit > 0 ? <span className="stack__seg stack__seg--profit" style={{ width: `${(profit / scale) * 100}%` }} /> : null}
        {profit < 0 ? <span className="stack__price" style={{ left: `${(price / scale) * 100}%` }} /> : null}
      </div>
      <table className="stack__table">
        <tbody>
          {rows.map(r => (
            <tr key={r.key}>
              <td>
                <i className={`swatch tone-${r.tone}`} />
                {t(r.label)}
              </td>
              <td className="r num">{fmtBrl(result.costStack[r.key], 2, locale)}</td>
              <td className="r num muted">{fmtPct(share(result.costStack[r.key]), 2, locale)}</td>
            </tr>
          ))}
          <tr className="stack__total">
            <td>
              <i className={`swatch ${profit > 0 ? 'tone-profit' : 'tone-loss'}`} />
              {profit > 0 ? t('stack.profit') : t('stack.loss')}
            </td>
            <td className={`r num ${profit > 0 ? 'sim-pos' : 'sim-neg'}`}>{fmtBrl(profit, 2, locale)}</td>
            <td className="r num">{fmtPct(result.netMarginPct, 2, locale)}</td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

// ---------- page ----------

export default function Simulator() {
  const [macro] = useSnapshots('macro');
  const { locale, sellerMode, t } = useI18n();
  const latest = macro.latest;
  const fx = resolveFx(latest);
  const cnyBrl = resolveCnyBrl(fx);

  const { state, set, replace } = useSimulatorState(cnyBrl);

  const input = buildOrderInput(state, fx, latest.usdBrl);
  const result = input ? computeOrderEconomics(state.channel, input) : null;
  const rows = input ? compareChannels(input) : [];
  const alerts = input ? detectPriceCliffs(state.channel, input) : [];

  const rawCnySource = latest.cnyBrlSource;
  const cnySourceLabel = fx?.kind === 'derived'
    ? t('fx.src.derived')
    : !rawCnySource
      ? t('fx.src.unknown')
      : rawCnySource === 'frankfurter_ecb_cross' || rawCnySource === 'bcb_cross_rate' || rawCnySource === 'frankfurter_ecb_fallback'
        ? t(`fx.src.${rawCnySource}` as I18nKey)
        : rawCnySource;
  const impliedUsdCny = fx?.kind === 'derived'
    ? fx.usdCny
    : (latest.impliedUsdCny ?? (latest.usdBrl !== null && cnyBrl !== null && cnyBrl > 0 ? latest.usdBrl / cnyBrl : null));
  const fxSource = t('fx.source', {
    ptaxDate: latest.usdBrlDate ?? '—',
    cnySource: cnySourceLabel,
    cnyDate: fx?.kind === 'derived' ? (latest.usdBrlDate ?? '—') : (latest.cnyBrlDate ?? latest.usdBrlDate ?? '—'),
    impliedUsdCny: fmtNumber(impliedUsdCny, 2, locale),
  });

  return (
    <div className="wrap page sim">
      <header className="sim-head">
        <h1>{t('sim.title')}</h1>
        <div className="sim-head__fx">
          <span className="chip num">USD/BRL {fmtNumber(latest.usdBrl, 4, locale)}</span>
          {sellerMode === 'cn_crossborder' ? <span className="chip num">CNY/BRL {fmtNumber(cnyBrl, 4, locale)}</span> : null}
          <TermTip term={t('fx.sourceTerm')}>{fxSource}</TermTip>
        </div>
      </header>

      <div className="sim-presets" role="group" aria-label={t('sim.presets')}>
        {PRESETS[sellerMode].map(p => (
          <button key={p.preset} type="button" aria-pressed={state.preset === p.preset} onClick={() => replace(p)}>
            {t(PRESET_LABEL[p.preset!])}
          </button>
        ))}
      </div>

      <div className="sim-layout">
        <form className="panel sim-inputs" onSubmit={event => event.preventDefault()}>
          <PriceAndChannel state={state} set={set} />
          <CostFields state={state} set={set} cnyBrl={cnyBrl} />
          <TaxFields state={state} set={set} />
          <AdsFields state={state} set={set} />
          <PrivatePrefill state={state} set={set} cnyBrl={cnyBrl} />
        </form>

        <div className="sim-verdict">
          {result ? (
            <>
              <HeroVerdict result={result} />
              {state.taxKind === 'remessa_conforme' && !result.channelSupportsRemessa ? (
                <p className="sim-cliff sim-cliff--near" role="status">
                  {CHANNEL_NAME[state.channel]} · {t('cmp.needsCnpj')}
                </p>
              ) : null}
              <CliffAlerts alerts={alerts} onPrice={sellingPriceBrl => set({ sellingPriceBrl })} />
            </>
          ) : (
            <p className="failure" role="alert">
              {t('sim.missingFx')}
            </p>
          )}
        </div>

        {result ? (
          <div className="sim-details">
            <ChannelCompare rows={rows} state={state} set={set} />
            {input ? <KitCompare input={input} state={state} set={set} /> : null}
            <CostStack result={result} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
