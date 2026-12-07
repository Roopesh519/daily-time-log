import { NextAuthOptions } from 'next-auth';
import GoogleProvider from 'next-auth/providers/google';
import CredentialsProvider from 'next-auth/providers/credentials';
import type { Adapter } from 'next-auth/adapters';
import { MongoDBAdapter } from '@next-auth/mongodb-adapter';
import { MongoClient } from 'mongodb';
import User from '@/lib/models/User';
import connectDB from '@/lib/mongodb';

export const GOOGLE_OAUTH_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/calendar.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

/**
 * NextAuth MongoDB adapter, created on first use. MongoDBAdapter starts
 * connecting as soon as it is constructed, so building it lazily keeps imports
 * of this module side-effect free: `next build` works without MONGODB_URI
 * (e.g. on Vercel, where it is provided at runtime).
 */
let mongoAdapter: Adapter | undefined;

function getMongoAdapter(): Adapter {
  if (!mongoAdapter) {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI environment variable is not set.');
    mongoAdapter = MongoDBAdapter(new MongoClient(uri).connect());
  }
  return mongoAdapter;
}

/**
 * Every method MongoDBAdapter implements. NextAuth wraps the adapter by
 * enumerating its own keys (`Object.keys(adapter)`), so the lazy stand-in must
 * be a plain object with one real key per method — a Proxy exposes none and
 * breaks sign-in with "getUserByAccount is not a function".
 */
const ADAPTER_METHODS = [
  'createUser',
  'getUser',
  'getUserByEmail',
  'getUserByAccount',
  'updateUser',
  'deleteUser',
  'linkAccount',
  'unlinkAccount',
  'getSessionAndUser',
  'createSession',
  'updateSession',
  'deleteSession',
  'createVerificationToken',
  'useVerificationToken',
] as const;

type AnyAdapterMethod = (...args: unknown[]) => unknown;

const lazyMongoAdapter = Object.fromEntries(
  ADAPTER_METHODS.map((name) => [
    name,
    (...args: unknown[]) => (getMongoAdapter()[name] as AnyAdapterMethod)(...args),
  ])
) as unknown as Adapter;

export const authOptions: NextAuthOptions = {
  adapter: lazyMongoAdapter,
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID!,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
      // openid-client's default 3.5 s timeout is too tight on slow networks.
      httpOptions: { timeout: 10_000 },
      authorization: {
        params: {
          // calendar.readonly: read events, calendar time zone and free/busy.
          // calendar.events: create, update and delete events (AI Timesheet Assistant).
          scope: GOOGLE_OAUTH_SCOPES.join(' '),
          access_type: 'offline',
          prompt: 'consent',
        },
      },
    }),
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials) {
        if (!credentials?.email || !credentials?.password) {
          return null;
        }

        try {
          await connectDB();
          const user = await User.findOne({ email: credentials.email });
          
          if (!user) {
            return null;
          }

          const isPasswordValid = await user.comparePassword(credentials.password);
          
          if (!isPasswordValid) {
            return null;
          }

          return {
            id: user._id.toString(),
            name: user.name,
            email: user.email,
          };
        } catch (error) {
          console.error('Auth error:', error);
          return null;
        }
      },
    }),
  ],
  session: {
    strategy: 'jwt',
    maxAge: 30 * 24 * 60 * 60, // 30 days
  },
  callbacks: {
    async jwt({ token, user, account }) {
      if (user) {
        token.id = user.id;
      }
      
      // Store Google tokens for calendar access. Tokens live only on the server
      // (encrypted JWT + database) and are never copied into the client session.
      if (account?.provider === 'google' && account.access_token) {
        token.googleConnected = true;

        try {
          await connectDB();
          const update: Record<string, unknown> = {
            'googleAuthTokens.accessToken': account.access_token,
            // NextAuth reports expires_at in seconds; store milliseconds.
            'googleAuthTokens.expiryDate': account.expires_at ? account.expires_at * 1000 : undefined,
            'googleAuthTokens.scope': account.scope,
          };
          // Google only returns a refresh token on consent; never overwrite a
          // stored refresh token with an empty value.
          if (account.refresh_token) {
            update['googleAuthTokens.refreshToken'] = account.refresh_token;
          }
          await User.updateOne({ _id: user.id }, { $set: update });
        } catch (error) {
          console.error('Error storing Google tokens:', error);
        }
      }
      
      return token;
    },
    async session({ session, token }) {
      if (token) {
        session.user.id = token.id as string;
        session.googleConnected = Boolean(token.googleConnected);
      }
      return session;
    },
    async redirect({ url, baseUrl }) {
      // Allows relative callback URLs
      if (url.startsWith("/")) return `${baseUrl}${url}`;
      // Allows callback URLs on the same origin
      else if (new URL(url).origin === baseUrl) return url;
      return baseUrl;
    },
  },
  pages: {
    signIn: '/auth/signin',
    // Show sign-in errors (e.g. Google OAuth failures) on our sign-in page.
    error: '/auth/signin',
  },
  secret: process.env.NEXTAUTH_SECRET,
};

declare module 'next-auth' {
  interface Session {
    user: {
      id: string;
      name: string;
      email: string;
    };
    /** True when the user signed in with Google in this session. Tokens stay server-side. */
    googleConnected?: boolean;
  }
}

