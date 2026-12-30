import Link from 'next/link';
import type { Metadata } from 'next';
import {
  ArrowRight,
  BarChart3,
  CreditCard,
  Crown,
  LineChart,
  QrCode,
  Radio,
  ScanLine,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
  Ticket,
  Wallet,
} from 'lucide-react';

import { Badge } from '@/frontend/components/ui/badge';
import { Button } from '@/frontend/components/ui/button';
import { Card, CardContent } from '@/frontend/components/ui/card';
import { Separator } from '@/frontend/components/ui/separator';
import {
  DEFAULT_COMMISSION_PERCENT,
  TOPUP_PACKAGES_USD,
  OFFLINE_SERVICE_FEE_PERCENT,
  WELCOME_BONUS_ACU,
} from '@/shared/constants/billing';

export const metadata: Metadata = {
  title: 'How it works',
  description:
    'How TicketRoyality works for attendees and organisers — discovery, secure QR ticketing, door check-in, payments, promotion and payouts.',
};

const ATTENDEE_STEPS = [
  {
    icon: Search,
    title: 'Find something worth going to',
    body: 'Search worldwide by name, or share your location and see what is on within 10 miles — the radius widens to 20 then 30 if nothing is close. Filter by category, free events, online events and live streams, or switch to the calendar and pick a date.',
  },
  {
    icon: Sparkles,
    title: 'Get recommendations that make sense',
    body: 'Our AI reads the categories you browse and attend and surfaces events you would actually book. If the model is busy, you still get interest-matched picks rather than an error.',
  },
  {
    icon: CreditCard,
    title: 'Check out how you like',
    body: `Card via Stripe, wallet via Bitripay, or mobile money for Congolese customers — Vodacom, Airtel, Orange and Africell, with the service fee shown up front and admin verification before the ticket is released.`,
  },
  {
    icon: QrCode,
    title: 'Keep every ticket in one place',
    body: 'Each ticket carries a unique QR code bound to that event, plus your name, tier, seat, price and venue. Download it, print it, or show it on your phone at the gate.',
  },
];

const ORGANISER_STEPS = [
  {
    icon: Ticket,
    title: 'Build the event',
    body: 'Tiers (early bird, general, VIP), presales and season tickets, hospitality tables sold on a deposit, pay-what-you-want, invite-only rates behind an access code, colour-coded seating with real seat labels — and physical, online or hybrid livestream formats.',
  },
  {
    icon: LineChart,
    title: 'Price it to sell out',
    // Automatic dynamic pricing + AI suggestion (STATUS "AI dynamic selling"). Never reprices
    // a tier held in a live checkout; automatic changes are capped and reversible.
    body: 'Switch on automatic pricing: a tier climbs when it’s nearly gone or selling fast, and softens if a date lags in its final fortnight — every change capped and reversible, emailed with a one-tap undo. Or take an AI price suggestion you approve yourself.',
  },
  {
    icon: ScanLine,
    title: 'Run the door without exposing your books',
    body: 'Share a scoped check-in link with gate staff. It validates tickets for that one event and nothing else — no sales figures, no customer records, no access to your other events — and keeps scanning with no signal at all, syncing every entry when it’s back.',
  },
  {
    icon: ShieldCheck,
    title: 'Reject what should be rejected',
    body: 'A ticket for a different event is refused. An already-scanned ticket is refused. A forwarded screenshot is stale within 30 seconds. Results are colour-coded so a volunteer can read them across a noisy foyer.',
  },
  {
    icon: Store,
    title: 'Sell at the door',
    // box-office.ts — walk-up sales through the one issuance path, PIN-gated staff link.
    body: 'Take walk-up sales in cash, card or mobile money — each a real, scannable, counted ticket at the same price as online. Hand your gate team a PIN-protected link and they sell without ever touching your login.',
  },
  {
    icon: BarChart3,
    title: 'Watch the numbers move',
    // 0% commission now, so the old "commission withheld" line is stale. The real analytics
    // are richer: sell-out projection, arrival curve from door scans, tier mix, no-show.
    body: 'Live sales and revenue, a sell-out projection that states its own confidence, an arrival curve built from real door scans to staff the gate, tier mix and no-show rate. Every table exports to CSV.',
  },
  {
    icon: Crown,
    title: 'Get your event seen',
    // STATUS: placements are enquiries, not a payment flow — but the homepage video ad is
    // real (organiser uploads an MP4 that plays while a Spotlight placement is active) and
    // the weekly newsletter is built. Reframed off the removed "purchase a slot" claim.
    body: 'Feature an event, upload a short video ad that plays muted in the homepage spotlight, and reach buyers through the weekly newsletter built from live events. Placements are arranged with us rather than charged by the click.',
  },
  {
    icon: Radio,
    title: 'Stream it live',
    // Live streaming & hybrid (STATUS, 19 tests): ticket-gated player, live chat, door time,
    // optional replay. No "polling"/"data model" vagueness — chat and replay actually work.
    body: 'A player only your ticket-holders can open, with live chat named from the ticket, a door that opens minutes before you start and an optional replay afterwards. Sell the room and the stream from one event.',
  },
];

export default function HowItWorksPage() {
  return (
    <div className="container max-w-5xl py-14">
      <div className="mb-12 text-center">
        <Badge variant="gold" className="mb-3">
          How it works
        </Badge>
        <h1 className="font-headline text-3xl font-bold sm:text-4xl">
          From first sale to <span className="text-royal">final scan</span>
        </h1>
        <p className="mx-auto mt-4 max-w-2xl text-muted-foreground">
          TicketRoyality is a premium ticketing and event management platform. Attendees get a
          faster, safer way to buy. Organisers get total control over inventory, entry and revenue.
        </p>
      </div>

      <section className="mb-14">
        <h2 className="mb-6 font-headline text-2xl font-bold">For attendees</h2>
        <div className="grid gap-x-14 sm:grid-cols-2">
          {ATTENDEE_STEPS.map((step, index) => (
            <div
              key={step.title}
              className="flex gap-5 border-t border-border/60 py-6 first:border-t-0 sm:[&:nth-child(2)]:border-t-0"
            >
              <span className="pt-1 font-mono text-xs tabular-nums text-primary/80">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div>
                <div className="flex items-center gap-2.5">
                  <step.icon className="h-4 w-4 shrink-0 text-primary" />
                  <h3 className="font-headline text-lg font-semibold leading-tight">{step.title}</h3>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <Separator className="my-12" />

      <section className="mb-14">
        <h2 className="mb-6 font-headline text-2xl font-bold">For organisers</h2>
        <div className="grid gap-x-14 sm:grid-cols-2 lg:grid-cols-3">
          {ORGANISER_STEPS.map((step, index) => (
            <div
              key={step.title}
              className="flex gap-5 border-t border-border/60 py-6 first:border-t-0 sm:[&:nth-child(2)]:border-t-0 lg:[&:nth-child(3)]:border-t-0"
            >
              <span className="pt-1 font-mono text-xs tabular-nums text-primary/80">
                {String(index + 1).padStart(2, '0')}
              </span>
              <div>
                <div className="flex items-center gap-2.5">
                  <step.icon className="h-4 w-4 shrink-0 text-primary" />
                  <h3 className="font-headline text-lg font-semibold leading-tight">{step.title}</h3>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <Separator className="my-12" />

      <section id="pricing" className="mb-14">
        <h2 className="mb-2 font-headline text-2xl font-bold">What it costs</h2>
        <p className="mb-6 text-muted-foreground">
          No monthly fee to publish. We take a cut of what you sell, and nothing when you sell
          nothing.
        </p>

        <div className="grid gap-5 sm:grid-cols-3">
          <Card>
            <CardContent className="p-6">
              <CreditCard className="mb-3 h-5 w-5 text-primary" />
              <h3 className="font-headline text-base font-semibold">Organiser commission</h3>
              <p className="mt-2 font-headline text-2xl font-bold text-primary">
                {DEFAULT_COMMISSION_PERCENT}%
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                You set the ticket value and you keep all of it. Buyers pay one
                TicketRoyality Service Fee — 3.99% + 49p per paid ticket, minimum 79p —
                and it is inside every price we show them, never added at checkout.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <Smartphone className="mb-3 h-5 w-5 text-primary" />
              <h3 className="font-headline text-base font-semibold">Mobile money</h3>
              <p className="mt-2 font-headline text-2xl font-bold text-primary">
                +{OFFLINE_SERVICE_FEE_PERCENT}%
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Mobile-money charge on Congolese payments, on top of the standard
                service fee — it funds the manual verification of every transfer. Paid
                by the customer and shown inside one total before paying.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="p-6">
              <Wallet className="mb-3 h-5 w-5 text-primary" />
              <h3 className="font-headline text-base font-semibold">AI credit (ACU)</h3>
              <p className="mt-2 font-headline text-2xl font-bold text-primary">
                {WELCOME_BONUS_ACU} ACU free
              </p>
              {/*
                The headline used to read "Cost × 4" — the internal markup, on a public
                pricing page. It answered a question nobody asked and invited a worse
                one. What a customer is buying is priced in ACU and shown before they
                spend any, so that is what this says.
              */}
              <p className="mt-1 text-sm text-muted-foreground">
                Every account starts with {WELCOME_BONUS_ACU} ACU free. Top up in{' '}
                {TOPUP_PACKAGES_USD.map((amount) => `$${amount}`).join(', ')} packages. Every AI
                action shows its ACU price before it runs.
              </p>
            </CardContent>
          </Card>
        </div>

        <p className="mt-6 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">Selling at scale, or want your own brand?</span>{' '}
          On a white-label plan you sell under your own name, set your own fan booking fee, and
          keep your own payout — TicketRoyality takes a small per-ticket cut instead of the
          buyer service fee. It’s enabled by arrangement:{' '}
          <Link href="/contact" className="text-primary underline-offset-4 hover:underline">
            talk to us
          </Link>
          .
        </p>
      </section>

      <div className="rounded-xl border border-primary/25 bg-primary/5 p-8 text-center">
        <h2 className="font-headline text-2xl font-bold">Ready to sell?</h2>
        <p className="mx-auto mt-3 max-w-xl text-muted-foreground">
          Set up your first event in a few minutes. You control when it goes live.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button variant="royal" asChild>
            <Link href="/register/organiser">
              Launch your event <ArrowRight className="h-4 w-4" />
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/events">Browse events</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
