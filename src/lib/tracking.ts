/*
 * 保存する URL から追跡用の引数を除く。署名付きの URL が壊れるので、ファイルを取得する URL には使わない。
 * 一覧は Firefox のものを写した（名前は小文字にし、utm_ で始まるものは接頭辞でまとめて除く）。
 * - 「追跡なしでリンクをコピー」：toolkit/components/antitracking/StripOnShareLists/MPL2/StripOnShare.json
 * - クエリーの除去：Remote Settings の main/query-stripping の stripList
 */

const GLOBAL = new Set([
  '_gl', 'li_fat_id', 'vero_conv', 'ymid', 'var', 's_cid', 'hsa_grp', 'hsa_cam', 'hsa_src', 'hsa_ad', 'hsa_acc',
  'hsa_kw', 'hsa_tgt', 'hsa_ver', 'hsa_la', 'hsa_ol', 'hsa_net', 'hsa_mt', 'wt_mc', '__hsfp', '__hssc', '__hstc',
  '_branch_match_id', '_bta_c', '_bta_tid', '_ga', '_hsenc', '_hsmi', '_ke', '_kx', '_su_rec', '_su_rec_id',
  'adgroupid', 'adid', 'adtype', 'bg_aid_k', 'bg_aid_v', 'bg_campaign', 'bg_kw', 'bg_source', 'bg_source_id',
  'channable', 'cto_pld', 'dm_i', 'ef_id', 'epik', 'fbadid', 'fbc_id', 'fbclid', 'h_ad_id', 'hsctatracking', 'im_ref',
  'klar_adid', 'klar_cpid', 'klar_source', 'matomo_campaign', 'matomo_cid', 'matomo_content', 'matomo_group',
  'matomo_keyword', 'matomo_medium', 'matomo_placement', 'matomo_source', 'mc_cid', 'mc_eid', 'meta_placement',
  'meta_site_source', 'mkwid', 'msclkid', 'mtm_campaign', 'mtm_cid', 'mtm_content', 'mtm_group', 'mtm_keyword',
  'mtm_medium', 'mtm_placement', 'mtm_source', 'nb_adtype', 'nb_ap', 'nb_expid_meta', 'nb_fii', 'nb_klid', 'nb_kwd',
  'nb_li_ms', 'nb_lp_ms', 'nb_mi', 'nb_mt', 'nb_pc', 'nb_pi', 'nb_placement', 'nb_ppi', 'nb_ti', 'nbt', 'ndclid',
  'padid', 'pcrid', 'piwik_campaign', 'piwik_keyword', 'piwik_kwd', 'pk_campaign', 'pk_cid', 'pk_content',
  'pk_keyword', 'pk_kwd', 'pk_medium', 'pk_source', 'pl_gc', 'redirect_log_mongo_id', 'redirect_mongo_id', 'rtbhc',
  'rtid', 's_kwcid', 'sb_referer_host', 'scadid', 'sccid', 'srsltid', 'trk_contact', 'trk_module', 'trk_msg',
  'trk_sid', 'ttadid', 'ttclid', 'tw_adid', 'tw_campaign', 'tw_content', 'tw_kwdid', 'tw_source', 'tw_term', 'twclid',
  'yclid', 'gclsrc', 'gpromocode', 'gqt', 'gad_campaignid', 'gad_source', 'gbraid', 'wbraid', 'gadid', 'gclid',
  'cq_cmp', 'cq_con', 'cq_med', 'cq_net', 'cq_plac', 'cq_plt', 'cq_src', 'cq_term', 'dclid', '_openstat', 'wickedid',
  'ysclid', 'oly_anon_id', 'oly_enc_id', '__s', 'vero_id', 'mkt_tok',
])

interface SiteRule {
  params: string[]
  /** このサイトとサブドメイン */
  sites: string[]
  /** このホストだけ */
  hosts?: string[]
}

const SITES: SiteRule[] = [
  { params: ['ref_src', 'ref_url'], sites: ['twitter.com', 'x.com'] },
  { params: ['igshid', 'ig_rid'], sites: ['instagram.com'] },
  {
    params: [
      '__mk_de_de', 'aaxitk', 'content-id', 'creativeid', 'crid', 'dib', 'dib_tag', 'eac_id', 'eac_link',
      'eac_selected', 'hsa_cr_id', 'ipredirectfrom', 'ipredirectoriginalurl', 'keywords', 'lp_asins', 'lp_query',
      'lp_slot', 'overridebasecountry', 'pageloadid', 'pd_rd_plhdr', 'pd_rd_r', 'pd_rd_w', 'pd_rd_wg', 'pf_rd_r',
      'pf_rd_p', 'plink', 'psc', 'ref', 'ref_', 'ref_pageloadid', 'sbo', 'social_share', 'source_code', 'sprefix',
      's_prefix', 'sp_csd', 'sr', 'store_ref',
    ],
    sites: [
      'amazon.com', 'amazon.de', 'amazon.nl', 'amazon.fr', 'amazon.co.jp', 'amazon.in', 'amazon.es', 'amazon.ac',
      'amazon.cn', 'amazon.eg', 'amazon.co.uk', 'amazon.it', 'amazon.pl', 'amazon.sg', 'amazon.ca', 'amazon.com.au',
      'amazon.com.br', 'amazon.com.mx', 'amazon.com.tr', 'amazon.sa', 'amazon.ae', 'amazon.se', 'amazon.ie',
      'amazon.co.za', 'audible.com', 'audible.co.uk', 'audible.de', 'audible.fr', 'audible.it', 'audible.ca',
      'audible.com.au', 'audible.co.jp', 'audible.in', 'audible.es', 'audible.com.br',
    ],
    hosts: ['www.amazon.com.be'],
  },
  { params: ['share'], sites: ['handelsblatt.com'] },
  {
    params: ['sp_atk', 'xptdk'],
    sites: [
      'shopee.co.id', 'shopee.tw', 'shopee.vn', 'shopee.ph', 'shopee.com.my', 'shopee.sg', 'shopee.com.br',
      'shopee.com.mx', 'shopee.com.co', 'shopee.cl',
    ],
  },
  { params: ['extparam'], sites: ['tokopedia.com'] },
  { params: ['si'], sites: ['spotify.com'] },
  { params: ['eventorigin', 'recid', 'recsource', 'searchid'], sites: ['meetup.com'] },
  { params: ['__cft__[0]', '__tn__'], sites: ['facebook.com'] },
  {
    params: ['wprov'],
    sites: ['wikipedia.org', 'wikimedia.org', 'mediawiki.org', 'w.wiki', 'wikidata.org', 'wikifunctions.org'],
  },
  { params: ['spm_id_from', 'broadcast_type', 'is_room_feed', 'live_from'], sites: ['bilibili.com'] },
  { params: ['hmb_source', 'hmb_medium', 'hmb_campaign'], sites: ['humblebundle.com'] },
  { params: ['rcm', 'ebp', 'alternatechannel', 'origin', 'lipi', 'isjobsearch'], sites: ['linkedin.com'] },
  {
    params: ['customid', 'toolid'],
    sites: [
      'ebay.at', 'ebay.ba', 'ebay.com', 'ebay.com.au', 'ebay.com.hk', 'ebay.com.my', 'ebay.com.ph', 'ebay.com.sg',
      'ebay.com.tw', 'ebay.co.uk', 'ebay.co.jp', 'ebay.co.kr', 'ebay.de', 'ebay.fr', 'ebay.it', 'ebay.es', 'ebay.ca',
      'ebay.nl', 'ebay.be', 'ebay.ch', 'ebay.cn', 'ebay.ie', 'ebay.pl',
    ],
  },
]

const within = (host: string, site: string) => host === site || host.endsWith(`.${site}`)

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' ')).toLowerCase()
  } catch {
    return raw.toLowerCase()
  }
}

/** 追跡用の引数を除いた URL。除くものがなければそのまま返し、ほかの引数の書き方は変えない。 */
export function withoutTracking(url: string): string {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return url
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.search.length < 2) return url
  const host = u.hostname
  const site = new Set(
    SITES.filter((r) => r.sites.some((s) => within(host, s)) || r.hosts?.includes(host)).flatMap((r) => r.params),
  )
  const drop = (pair: string) => {
    const key = decodeKey(pair.split('=', 1)[0] ?? '')
    return key.startsWith('utm_') || GLOBAL.has(key) || site.has(key)
  }
  const pairs = u.search.slice(1).split('&')
  const kept = pairs.filter((p) => !drop(p))
  if (kept.length === pairs.length) return url
  u.search = kept.filter(Boolean).join('&')
  return u.href
}

export const cleanUrl = (url: string | undefined) => (url ? withoutTracking(url) : undefined)
