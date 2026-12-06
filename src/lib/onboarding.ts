export const PREF_STORAGE_KEY = 'mitooshi:prefs:v1';
export const ONBOARDING_STORAGE_KEY = 'mitooshi:onboarding:v1';

export type TutorialAxis = 'theme' | 'council';
export type TutorialPeriod = 'recent3m' | 'recent6m' | 'all';
export type TutorialDensity = 'comfortable' | 'compact';
export type TutorialThemeMode = 'light' | 'dark';
export type TrackingStyleId = 'cross-theme' | 'by-council' | 'broad-history';

export interface RoleOption {
  id: string;
  label: string;
  sub: string;
  themes: string[];
  councils: { id: string; label: string; groupLabel: string }[];
  guideNote: string;
}

export interface TrackingStyleOption {
  id: TrackingStyleId;
  label: string;
  sub: string;
  recommended?: boolean;
  defaultAxis: TutorialAxis;
  defaultPeriod: TutorialPeriod;
  density: TutorialDensity;
}

export interface OnboardingState {
  version: 1;
  completedAt?: string | null;
  dismissedAt?: string | null;
  roles: string[];
  trackingStyle: TrackingStyleId;
}

export interface UserPrefs {
  theme: TutorialThemeMode;
  density: TutorialDensity;
  hoverMode: 'popup' | 'off';
  skipLp: boolean;
  pinLpCampus?: boolean;
  defaultAxis: TutorialAxis;
  defaultPeriod: TutorialPeriod;
  priorityThemes: string[];
}

export const ROLE_OPTIONS: RoleOption[] = [
  {
    id: 'planning-ir',
    label: '企画・IR・大学経営',
    sub: '認証評価、運営費交付金、私大改革、地域連携、将来像',
    themes: ['university-finance', 'chi-no-sowa', 'quality-assurance'],
    councils: [
      { id: 'daigaku-bunkakai', label: '大学分科会', groupLabel: '中教審' },
      { id: 'koutou-arikata', label: '高等教育の在り方特別部会', groupLabel: '中教審' },
      { id: 'kokuritsu-koufukin', label: '国立大運営費交付金検討会', groupLabel: '文科省 検討会' },
      { id: 'shidai-2040', label: '私立大学の在り方検討会議', groupLabel: '文科省 検討会' },
      { id: 'chiiki-daigaku', label: '地域大学振興有識者会議', groupLabel: '文科省 検討会' },
    ],
    guideNote:
      '知の総和答申後の制度設計や交付金・私大支援は、中教審・文科省検討会・財務省財政審をまたいで動くため「テーマ別」の上段3行から追うのが近道です。',
  },
  {
    id: 'academic-qa',
    label: '教務・質保証・入試',
    sub: '教育課程、教学マネジメント、新たな評価、学生調査、入学者選抜',
    themes: ['quality-assurance', 'chi-no-sowa', 'faculty-staff-sd'],
    councils: [
      { id: 'shitsu-hosho', label: '質向上・質保証システム部会', groupLabel: '中教審' },
      { id: 'arata-hyoka-wg', label: '新たな評価の在り方WG', groupLabel: '中教審' },
      { id: 'tokurei-seido', label: '教育課程等特例制度運営委', groupLabel: '中教審' },
      { id: 'nyushi-kyogikai', label: '大学入学者選抜協議会', groupLabel: '文科省 検討会' },
      { id: 'gakusei-chosa', label: '全国学生調査有識者会議', groupLabel: '文科省 検討会' },
    ],
    guideNote:
      '認証評価の見直しやカリキュラム特例は「認証評価・質保証」行で横断しつつ、個別基準は「質保証システム部会」「評価WG」の会議体別年表で初回から確認できます。',
  },
  {
    id: 'ai-dx',
    label: '情報・生成AI・大学DX',
    sub: '生成AIガイドライン、教育DX、デジタル人材育成、学術情報基盤',
    themes: ['ax-generative-ai', 'quality-assurance'],
    councils: [
      { id: 'digital-kiban', label: 'デジタル学習基盤特別委員会', groupLabel: '中教審' },
      { id: 'ai-for-science', label: 'AI for Science推進委員会', groupLabel: '文科省 検討会' },
      { id: 'digital-jinzai', label: 'デジタル人材育成推進協議会', groupLabel: '文科省 検討会' },
      { id: 'digital-library', label: '2030デジタル・ライブラリー検討会', groupLabel: '文科省 検討会' },
      { id: 'digital-gyozai', label: 'デジタル行財政改革会議', groupLabel: '他府省・内閣' },
    ],
    guideNote:
      '生成AIやDXの議論は教育・研究・行財政に分散しています。「生成AI・教育DX」テーマを最上段に置くと、省庁をまたぐ新着資料を見落とさずに追えます。',
  },
  {
    id: 'research-grad',
    label: '研究支援・大学院・高専',
    sub: '博士人材支援、科研費改革、研究環境、国際卓越、高専機能強化',
    themes: ['graduate-kosen', 'university-finance'],
    councils: [
      { id: 'daigakuin', label: '大学院部会', groupLabel: '中教審' },
      { id: 'kenkyuhi', label: '科技審 研究費部会', groupLabel: '科技審・評価委' },
      { id: 'gakujutsu-bunkakai', label: '科技審 学術分科会', groupLabel: '科技審・評価委' },
      { id: 'takuetsu-daigaku', label: '国際卓越研究大学AB', groupLabel: '文科省 検討会' },
      { id: 'kosen-kinou', label: '高専機能強化検討会', groupLabel: '文科省 検討会' },
    ],
    guideNote:
      '大学院・博士支援と科研費・CSTIの議論を「大学院・高専・科研費」で束ねています。科技審の各部会は上部メニュー「科技審・評価委」から一覧できます。',
  },
  {
    id: 'fd-sd-hr',
    label: 'FD/SD・人事・教職課程',
    sub: '教職員の能力開発、教員養成、法人ガバナンス、病院・組織運営',
    themes: ['faculty-staff-sd', 'chi-no-sowa'],
    councils: [
      { id: 'kyoin-yosei', label: '中教審 教員養成部会', groupLabel: '中教審' },
      { id: 'daigaku-bunkakai', label: '大学分科会', groupLabel: '中教審' },
      { id: 'governance-code', label: '国立大ガバナンス・コード会議', groupLabel: '文科省 検討会' },
      { id: 'kokuritsu-soshiki-wg', label: '国立大 組織・業務全般見直しWG', groupLabel: '科技審・評価委' },
    ],
    guideNote:
      '教職課程の改正や教職員集団の在り方は「教職員・教職課程」テーマに集約しています。過去回次が多い教員養成部会も会議体選択で通覧できます。',
  },
];

export const TRACKING_STYLE_OPTIONS: TrackingStyleOption[] = [
  {
    id: 'cross-theme',
    label: '論点の流れを横断して追う',
    sub: '複数省庁・部会にまたがる最近の動きをテーマ別に確認（週1〜月1の確認向け）',
    recommended: true,
    defaultAxis: 'theme',
    defaultPeriod: 'recent3m',
    density: 'comfortable',
  },
  {
    id: 'by-council',
    label: '公式の会議体ごとに追う',
    sub: '設置された審議会・検討会単位で開催回と配付資料を確認（所管担当向け）',
    defaultAxis: 'council',
    defaultPeriod: 'recent6m',
    density: 'compact',
  },
  {
    id: 'broad-history',
    label: '半年〜通年の経緯を広く見渡す',
    sub: '情報量を詰めたコンパクト行で、答申や制度改正までの流れを俯瞰（調査・企画向け）',
    defaultAxis: 'theme',
    defaultPeriod: 'recent6m',
    density: 'compact',
  },
];

export const DEFAULT_USER_PREFS: UserPrefs = {
  theme: 'light',
  density: 'comfortable',
  hoverMode: 'popup',
  skipLp: false,
  defaultAxis: 'theme',
  defaultPeriod: 'recent3m',
  priorityThemes: [],
};

export function sanitizePriorityThemes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim() && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function loadUserPrefs(): UserPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREF_STORAGE_KEY) || '{}');
    return {
      theme: raw.theme === 'dark' ? 'dark' : 'light',
      density: raw.density === 'compact' ? 'compact' : 'comfortable',
      hoverMode: raw.hoverMode === 'off' ? 'off' : 'popup',
      skipLp: Boolean(raw.skipLp),
      pinLpCampus: Boolean(raw.pinLpCampus),
      defaultAxis: raw.defaultAxis === 'council' ? 'council' : 'theme',
      defaultPeriod:
        raw.defaultPeriod === 'recent6m' || raw.defaultPeriod === 'all' ? raw.defaultPeriod : 'recent3m',
      priorityThemes: sanitizePriorityThemes(raw.priorityThemes),
    };
  } catch {
    return { ...DEFAULT_USER_PREFS };
  }
}

export function saveUserPrefs(patch: Partial<UserPrefs>): UserPrefs {
  let rawExisting: Record<string, unknown> = {};
  try {
    rawExisting = JSON.parse(localStorage.getItem(PREF_STORAGE_KEY) || '{}') || {};
  } catch {
    rawExisting = {};
  }
  const merged: UserPrefs = {
    ...loadUserPrefs(),
    ...patch,
  };
  if (patch.priorityThemes !== undefined) {
    merged.priorityThemes = sanitizePriorityThemes(patch.priorityThemes);
  }
  try {
    localStorage.setItem(
      PREF_STORAGE_KEY,
      JSON.stringify({
        ...rawExisting,
        ...merged,
      })
    );
  } catch {}
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', merged.theme);
    document.documentElement.setAttribute('data-density', merged.density);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mitooshi-prefs-change', { detail: merged }));
  }
  return merged;
}

export function loadOnboardingState(): OnboardingState | null {
  try {
    const raw = localStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const roles = Array.isArray(parsed.roles) ? parsed.roles.filter((r: unknown) => typeof r === 'string') : [];
    const style: TrackingStyleId =
      parsed.trackingStyle === 'by-council' || parsed.trackingStyle === 'broad-history'
        ? parsed.trackingStyle
        : 'cross-theme';
    return {
      version: 1,
      completedAt: typeof parsed.completedAt === 'string' ? parsed.completedAt : null,
      dismissedAt: typeof parsed.dismissedAt === 'string' ? parsed.dismissedAt : null,
      roles,
      trackingStyle: style,
    };
  } catch {
    return null;
  }
}

export function saveOnboardingState(state: OnboardingState): void {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(state));
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('aramashi-onboarding-change', { detail: state }));
  }
}

export function deriveRecommendation(roles: string[], trackingStyle: TrackingStyleId): {
  defaultAxis: TutorialAxis;
  defaultPeriod: TutorialPeriod;
  density: TutorialDensity;
  priorityThemes: string[];
  recommendedCouncils: { id: string; label: string; groupLabel: string }[];
  guideNotes: string[];
} {
  const styleOpt =
    TRACKING_STYLE_OPTIONS.find((s) => s.id === trackingStyle) || TRACKING_STYLE_OPTIONS[0];

  const themeSet = new Set<string>();
  const councilMap = new Map<string, { id: string; label: string; groupLabel: string }>();
  const guideNotes: string[] = [];

  for (const roleId of roles) {
    const r = ROLE_OPTIONS.find((x) => x.id === roleId);
    if (!r) continue;
    for (const slug of r.themes) themeSet.add(slug);
    for (const c of r.councils) {
      if (!councilMap.has(c.id)) councilMap.set(c.id, c);
    }
    guideNotes.push(r.guideNote);
  }

  return {
    defaultAxis: styleOpt.defaultAxis,
    defaultPeriod: styleOpt.defaultPeriod,
    density: styleOpt.density,
    priorityThemes: Array.from(themeSet),
    recommendedCouncils: Array.from(councilMap.values()).slice(0, 6),
    guideNotes,
  };
}
