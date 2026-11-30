/**
 * Settings → Sign-in methods (docs/plans/android-app/spec.md). A member adds
 * Apple or Google to the account they're signed in to, so either one signs
 * in to the same account on the web, the iPhone (Apple only) and Android.
 * The gateway runs the provider's redirect and comes back to
 * `#settings/sign-in?linked=<provider>` or `?link=<problem>`.
 */
export type SignInProvider = 'apple' | 'google';

export interface SignInIdentity {
  provider: SignInProvider;
  email: string | null;
  created_at: number | null;
}

export interface SignInRow {
  provider: SignInProvider;
  name: string;
  added: boolean;
  email: string | null;
  /** Where the browser goes to add this sign-in, when it can be added. */
  addHref: string | null;
  /** Google can be removed while another sign-in remains; Apple can't be removed here. */
  removable: boolean;
}

export const SIGN_IN_HASH = '#settings/sign-in';

export function signInRows(identities: SignInIdentity[], googleOffered: boolean): SignInRow[] {
  const find = (provider: SignInProvider) => identities.find((identity) => identity.provider === provider) ?? null;
  const apple = find('apple');
  const google = find('google');
  const rows: SignInRow[] = [{
    provider: 'apple', name: 'Apple', added: !!apple, email: apple?.email ?? null,
    addHref: apple ? null : '/auth/apple/start?link=1', removable: false,
  }];
  if (google || googleOffered) {
    rows.push({
      provider: 'google', name: 'Google', added: !!google, email: google?.email ?? null,
      addHref: google ? null : '/auth/google/start?link=1', removable: !!google && identities.length > 1,
    });
  }
  return rows;
}

const ADDED: Record<SignInProvider, string> = {
  apple: 'Apple added. You can sign in with Apple here, in the iPhone app and in the Android app.',
  google: 'Google added. You can sign in with Google here and in the Android app.',
};

const PROBLEMS: Record<string, string> = {
  in_use: 'That sign-in already belongs to another Très Fort account, so it wasn’t added. Nothing changed.',
  already: 'This account already has a sign-in of that kind. Remove it first to use a different one.',
  cancelled: 'Nothing was added.',
  unavailable: 'Adding that sign-in isn’t available right now.',
  failed: 'That didn’t work. Nothing was added; try again.',
};

/** What a return from the provider says, or null when the address has none. */
export function signInResultFrom(hash: string): { kind: 'done' | 'error'; text: string } | null {
  const query = /^#settings\/sign-in\?(.*)$/.exec(hash)?.[1];
  if (query === undefined) return null;
  const params = new URLSearchParams(query);
  const linked = params.get('linked');
  if (linked === 'apple' || linked === 'google') return { kind: 'done', text: ADDED[linked] };
  const problem = params.get('link');
  if (problem === null) return null;
  return { kind: 'error', text: PROBLEMS[problem] ?? PROBLEMS.failed! };
}

/** The sign-in page's "Create account with Google" address, keeping where sign-in was going. */
export function createWithGoogleHref(returnPath: string | null): string {
  return `/auth/google/start?create=1${returnPath ? `&return=${encodeURIComponent(returnPath)}` : ''}`;
}
