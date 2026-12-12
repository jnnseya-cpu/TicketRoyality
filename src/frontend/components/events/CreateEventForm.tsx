'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { zodResolver } from '@hookform/resolvers/zod';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';
import { AlertCircle, CalendarIcon, Check, Loader2, MapPin, PlusCircle, Sparkles, Trash2 } from 'lucide-react';

import { Button } from '@/frontend/components/ui/button';
import { Calendar } from '@/frontend/components/ui/calendar';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/frontend/components/ui/card';
import { Checkbox } from '@/frontend/components/ui/checkbox';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/frontend/components/ui/form';
import { Input } from '@/frontend/components/ui/input';
import { Label } from '@/frontend/components/ui/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/frontend/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/frontend/components/ui/select';
import { Separator } from '@/frontend/components/ui/separator';
import { Textarea } from '@/frontend/components/ui/textarea';
import { SeatMapPreview } from '@/frontend/components/events/SeatMapPreview';
import { SeatMapBuilder } from '@/frontend/components/events/SeatMapBuilder';
import { SeatMapCanvas } from '@/frontend/components/events/SeatMapCanvas';
import { MediaPicker } from '@/frontend/components/media/MediaPicker';
import { VideoAdPicker } from '@/frontend/components/media/VideoAdPicker';
import { TierEconomics } from '@/frontend/components/pricing/TierEconomics';
import { Switch } from '@/frontend/components/ui/switch';
import { describeError } from '@/shared/errors';
import { cn } from '@/shared/utils';
import { authedFetch } from '@/frontend/lib/authed-fetch';
import { scoreEventListing } from '@/shared/seo-score';
import { computeOrderFees, toMajor, toMinor } from '@/shared/fees';
import { useToast } from '@/frontend/hooks/use-toast';
import { createEvent, updateEvent } from '@/shared/data/repositories';
import { CATEGORY_GROUPS, categoryValue, parseCategoryValue } from '@/shared/constants/categories';
import { COUNTRIES } from '@/shared/constants/countries';
import { CURRENCY_OPTIONS, SETTLEABLE_BY_STRIPE } from '@/shared/constants/currencies';
import { eventImageSeed } from '@/shared/constants/placeholder-images';
import type { Event, UserProfile } from '@/shared/types';

/**
 * ISO → the `yyyy-MM-ddTHH:mm` a `datetime-local` input needs, in the organiser's own
 * timezone. Slicing the ISO string instead would show a UK organiser a UTC time and
 * quietly move their 7pm presale by an hour every summer.
 */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const SECTION_COLORS = ['#E0A82E', '#3B82F6', '#EF4444', '#10B981', '#A855F7', '#F97316'];

const ticketTierSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1, 'Name this tier.'),
  description: z.string().optional(),
  price: z.coerce.number().min(0, 'Price cannot be negative.'),
  quantity: z.coerce.number().int().min(1, 'At least one ticket.'),
  /**
   * `choose` is pay-what-you-want: the giver names the amount, above `minPrice`. A mode
   * rather than a separate tier type because everything downstream — inventory,
   * issuance, the fee, the payout — is identical; only who decides the number changes.
   */
  pricing: z.enum(['fixed', 'choose']),
  minPrice: z.coerce.number().min(0),
  suggestedPrice: z.coerce.number().min(0),
  /** `hidden` needs an access code to see and, more importantly, to buy. */
  visibility: z.enum(['public', 'hidden']),
  /**
   * Write-only in this form. The code is never returned to the browser — the organiser
   * sees which tiers have one, not what it is, because a form that repopulates a secret
   * is a secret in every screen share.
   */
  accessCode: z.string().optional(),
  /** `datetime-local` strings. Empty means no bound at that end. */
  salesStart: z.string().optional(),
  salesEnd: z.string().optional(),
  /** Gates the tier on attendance the buyer actually has. `none` is everybody. */
  minLoyaltyTier: z.enum(['none', 'member', 'regular', 'patron']),
  /**
   * Prices by who is attending — Adult, Child, Student (docs/23 §7). Empty means the
   * tier has one price. All types share this tier's capacity, and the server prices
   * every checkout line from these, never from the browser.
   */
  attendeeTypes: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1, 'Name this ticket type.'),
        price: z.coerce.number().min(0),
        /** docs/25 §20 — this type may not attend alone. */
        needsCompanion: z.boolean().optional(),
        /** 0 or absent = no ratio; one companion covers any number. */
        maxPerCompanion: z.coerce.number().int().min(0).max(20).optional(),
      })
    )
    .optional(),
}).superRefine((tier, ctx) => {
  /*
   * A priced tier whose attendee types are ALL free is a contradiction, not a
   * configuration: the tier says £X, and every buyer pays £0 because a type price is
   * the price for whoever picks it. This exact state once sold a live event's tickets
   * for nothing. Mixed is fine (free Under-5s beside a paid Adult); all-free beside a
   * price is refused at save, where it is one field away from fixed.
   */
  const types = tier.attendeeTypes ?? [];
  if (
    tier.pricing === 'fixed' &&
    tier.price > 0 &&
    types.length > 0 &&
    types.every((type) => type.price === 0)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['attendeeTypes'],
      message: `Every attendee type is £0 while the tier costs money — buyers would pay nothing. Set the type prices (they are what buyers actually pay), or remove the types to sell at the tier price.`,
    });
  }
});

const seatingSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1, 'Name this section.'),
  color: z.string().min(1),
  price: z.coerce.number().min(0),
  startRow: z.string().min(1).max(1, 'One letter, e.g. A.'),
  rows: z.coerce.number().int().min(1).max(26),
  seatsPerRow: z.coerce.number().int().min(1).max(60),
  /**
   * The tier these seats consume.
   *
   * Empty leaves the section as it has always been: a picture of the room, priced but not
   * chosen from. Setting it turns the section into real seat-level inventory, because a
   * seat then holds a place in that tier — one number rather than two that agree until
   * they do not.
   */
  tierId: z.string().optional(),
  /** How the rows lie — docs/23 §5. Geometry only; seat labels never change. */
  shape: z.enum(['straight', 'curve', 'arc', 'angled', 'vertical']).optional(),
  /** docs/23 §10 — refuse selections that strand a single empty seat. */
  preventOrphans: z.boolean().optional(),
  curveDegrees: z.coerce.number().int().min(10).max(180).optional(),
  /**
   * The room, when it is not a rectangle.
   *
   * Absent means the rectangle above is the room, which is true of most of them and is
   * exactly what every section built before this existed keeps doing.
   */
  rowSpec: z
    .array(
      z.object({
        name: z.string().min(1),
        seats: z.coerce.number().int().min(1).max(80),
        from: z.coerce.number().int().min(1).optional(),
        missing: z.array(z.coerce.number().int().min(1)).optional(),
        aisleAfter: z.array(z.coerce.number().int().min(1)).optional(),
        offset: z.coerce.number().int().min(0).max(20).optional(),
      })
    )
    .optional(),
  /** Comma-separated labels. Sold to nobody. */
  unavailableSeats: z.string().optional(),
  accessibleSeats: z.string().optional(),
  /** Floor-plan canvas positions — seat label → {x, y}. Geometry only; identity is the label. */
  seatCoords: z.record(z.object({ x: z.number(), y: z.number() })).optional(),
});

/** "A1, A2,a3" → ["A1","A2","A3"]. Tolerant of how a human types a list. */
function parseSeatList(value: string | undefined): string[] {
  return (value ?? '')
    .split(/[,\s]+/)
    .map((seat) => seat.trim().toUpperCase())
    .filter(Boolean);
}

/**
 * A zone is a door, not a price band.
 *
 * `capacity` is a string in the form because an empty field must mean "uncapped" rather
 * than zero — a main gate with capacity 0 would refuse everybody, and that is exactly the
 * mistake a numeric input with a blank default invites.
 */
const zoneSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1, 'Name this zone.'),
  allowedTierIds: z.array(z.string()),
  capacity: z.string().optional(),
  reEntry: z.boolean(),
});

/**
 * A hospitality package is a table, not a tier.
 *
 * It references a tier rather than carrying its own price, so the table sells from the
 * same inventory every other ticket sells from and there is no second way to charge.
 * `covers` seats of that tier are consumed by one booking.
 */
const hospitalitySchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1, 'Name this package.'),
  tierId: z.string().min(1, 'Choose the ticket type it is priced from.'),
  covers: z.coerce.number().int().min(1, 'A table seats at least one.').max(60),
  // One per line in the form, an array on the event. A textarea is the honest control
  // for a list nobody knows the length of in advance.
  inclusions: z.string(),
  depositPercent: z.coerce.number().int().min(1).max(100),
  balanceDueDate: z.string().optional(),
  zoneId: z.string().optional(),
});

/**
 * A sponsor on the event page.
 *
 * `code` ties them to a tracked link, so "we put your logo in front of 4,000 people" can
 * be answered with clicks and sales rather than asserted. A sponsor link is normally 0%
 * — it measures, it does not earn.
 */
/**
 * A session is inventory inside the event, not a separate event.
 *
 * `capacity` is a string so an empty field means "no limit" rather than zero — a keynote
 * with capacity 0 would be bookable by nobody, which is exactly the mistake a numeric
 * input with a blank default invites. The same reasoning as venue zones.
 */
const sessionSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1, 'Name this session.'),
  description: z.string().optional(),
  start: z.string().min(1, 'When does it start?'),
  end: z.string().min(1, 'When does it end?'),
  track: z.string().optional(),
  location: z.string().optional(),
  speakerNames: z.string().optional(),
  capacity: z.string().optional(),
  allowedTierIds: z.array(z.string()),
});

const sponsorSchema = z.object({
  name: z.string().min(1, 'Name the sponsor.'),
  logoUrl: z.string().url('Enter a valid image URL.'),
  url: z.string().url('Enter a valid URL.').optional().or(z.literal('')),
  code: z.string().optional(),
});

const speakerSchema = z.object({
  name: z.string().min(1, 'Enter a name.'),
  title: z.string().min(1, 'Enter a title.'),
  photoUrl: z.string().url('Enter a valid URL.').optional().or(z.literal('')),
});

/** ISO instant → the `YYYY-MM-DDTHH:mm` a datetime-local input shows, in local time. */
function isoToLocalInput(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const schema = z
  .object({
    title: z.string().min(4, 'Give the event a clear title.'),
    description: z.string().min(20, 'Describe the event in at least 20 characters.'),
    category: z.string().min(1, 'Choose a category.'),
    imageUrl: z.string().url('Enter a valid image URL.').optional().or(z.literal('')),
    coverImageUrl: z.string().url('Enter a valid image URL.').optional().or(z.literal('')),
    videoAdUrl: z.string().url('Enter a valid video URL.').optional().or(z.literal('')),
    date: z.date({ required_error: 'Choose a date.' }),
    time: z.string().regex(/^\d{2}:\d{2}$/, 'Use HH:MM.'),
    // Optional held-release moment (a datetime-local string). Empty means tickets are
    // usable the instant they are bought. Capped at 7 days before the event by the refine.
    ticketReleaseAt: z.string().optional(),
    eventType: z.enum(['physical', 'online', 'livestream']),
    location: z.string().optional(),
    country: z.string().optional(),
    lat: z.string().optional(),
    lng: z.string().optional(),
    onlineLink: z.string().url('Enter a valid URL.').optional().or(z.literal('')),
    streamUrl: z.string().url('Enter a valid URL.').optional().or(z.literal('')),
    replayUrl: z.string().url('Enter a valid URL.').optional().or(z.literal('')),
    replayUntil: z.string().optional(),
    chatEnabled: z.boolean(),
    currency: z.string().min(3),
    ticketTiers: z.array(ticketTierSchema).min(1, 'Add at least one ticket tier.'),
    seating: z.array(seatingSchema),
    /* Fundraising alongside the tickets. Off unless it is switched on. */
    givingEnabled: z.boolean(),
    givingCharityNumber: z.string().optional(),
    givingAppeal: z.string().max(160, 'Keep the appeal to one line.').optional(),
    givingSuggested: z.string().optional(),
    zones: z.array(zoneSchema),
    hospitality: z.array(hospitalitySchema),
    speakers: z.array(speakerSchema),
    sponsors: z.array(sponsorSchema),
    sessions: z.array(sessionSchema),
    isRecurring: z.boolean(),
    recurrenceFrequency: z.enum(['weekly', 'monthly']).optional(),
    recurrenceEndDate: z.date().optional(),
    featured: z.boolean(),
    publish: z.boolean(),
    unlisted: z.boolean(),
    autoUpgradeOnSellout: z.boolean(),
  })
  .superRefine((values, ctx) => {
    // The date+time must be in the future.
    const [hours, minutes] = values.time.split(':').map(Number);
    const when = new Date(values.date);
    when.setHours(hours, minutes, 0, 0);
    if (when.getTime() <= Date.now()) {
      ctx.addIssue({ path: ['time'], code: 'custom', message: 'The event must start in the future.' });
    }

    // Location fields are only required for physical events.
    if (values.eventType === 'physical') {
      if (!values.location || values.location.length < 3) {
        ctx.addIssue({ path: ['location'], code: 'custom', message: 'Enter the venue.' });
      }
      if (!values.country) {
        ctx.addIssue({ path: ['country'], code: 'custom', message: 'Select a country.' });
      }
    }
    if (values.eventType === 'online' && !values.onlineLink) {
      ctx.addIssue({ path: ['onlineLink'], code: 'custom', message: 'Add the joining link.' });
    }
    if (values.eventType === 'livestream' && !values.streamUrl) {
      ctx.addIssue({ path: ['streamUrl'], code: 'custom', message: 'Add the stream URL.' });
    }
    /*
     * A package priced from a tier that no longer exists cannot be sold, and a deposit
     * with no due date can never be chased — the hold that reserves the table would run
     * to the event and the organiser would find out on the night.
     */
    values.sessions.forEach((session, index) => {
      if (
        session.start &&
        session.end &&
        new Date(session.end).getTime() <= new Date(session.start).getTime()
      ) {
        ctx.addIssue({
          path: ['sessions', index, 'end'],
          code: 'custom',
          message: 'This ends before it starts.',
        });
      }
    });

    // Held ticket release: at least 7 days before the event, so a held ticket always
    // becomes usable with time to spare rather than at the door.
    if (values.ticketReleaseAt) {
      const release = new Date(values.ticketReleaseAt);
      const [rh, rm] = values.time.split(':').map(Number);
      const eventAt = new Date(values.date);
      eventAt.setHours(rh || 0, rm || 0, 0, 0);
      const cutoff = eventAt.getTime() - 7 * 86_400_000;
      if (Number.isNaN(release.getTime())) {
        ctx.addIssue({ path: ['ticketReleaseAt'], code: 'custom', message: 'Enter a valid date and time.' });
      } else if (release.getTime() > cutoff) {
        ctx.addIssue({
          path: ['ticketReleaseAt'],
          code: 'custom',
          message: 'Ticket release must be at least 7 days before the event.',
        });
      }
    }

    values.ticketTiers.forEach((tier, index) => {
      if (
        tier.salesStart &&
        tier.salesEnd &&
        new Date(tier.salesEnd).getTime() <= new Date(tier.salesStart).getTime()
      ) {
        ctx.addIssue({
          path: ['ticketTiers', index, 'salesEnd'],
          code: 'custom',
          message: 'This closes before it opens, so it would never be on sale.',
        });
      }
    });

    values.hospitality.forEach((pkg, index) => {
      if (pkg.tierId && !values.ticketTiers.some((t) => t.id === pkg.tierId)) {
        ctx.addIssue({
          path: ['hospitality', index, 'tierId'],
          code: 'custom',
          message: 'That ticket type has been removed. Choose another.',
        });
      }
      if (pkg.depositPercent < 100 && !pkg.balanceDueDate) {
        ctx.addIssue({
          path: ['hospitality', index, 'balanceDueDate'],
          code: 'custom',
          message: 'A deposit needs a date the balance is due by.',
        });
      }
      if (pkg.balanceDueDate && new Date(pkg.balanceDueDate).getTime() > values.date.getTime()) {
        ctx.addIssue({
          path: ['hospitality', index, 'balanceDueDate'],
          code: 'custom',
          message: 'The balance has to be due before the event, not after it.',
        });
      }
    });

    if (values.isRecurring && !values.recurrenceEndDate) {
      ctx.addIssue({
        path: ['recurrenceEndDate'],
        code: 'custom',
        message: 'Choose when the series ends.',
      });
    }
  });

type FormValues = z.infer<typeof schema>;

function defaultsFor(event?: Event): FormValues {
  if (!event) {
    return {
      title: '',
      description: '',
      category: '',
      imageUrl: '',
      coverImageUrl: '',
      videoAdUrl: '',
      date: new Date(Date.now() + 30 * 86_400_000),
      time: '19:00',
      ticketReleaseAt: '',
      eventType: 'physical',
      location: '',
      country: 'United Kingdom',
      lat: '',
      lng: '',
      onlineLink: '',
      streamUrl: '',
      replayUrl: '',
      replayUntil: '',
      chatEnabled: true,
      currency: 'GBP',
      ticketTiers: [
        {
          id: 'general',
          name: 'General Admission',
          description: '',
          price: 25,
          quantity: 200,
          pricing: 'fixed' as const,
          minPrice: 0,
          suggestedPrice: 0,
          visibility: 'public' as const,
          accessCode: '',
          salesStart: '',
          salesEnd: '',
          minLoyaltyTier: 'none' as const,
        },
      ],
      seating: [],
      givingEnabled: false,
      givingCharityNumber: '',
      givingAppeal: '',
      givingSuggested: '5, 10, 25',
      zones: [],
      hospitality: [],
      speakers: [],
      sponsors: [],
      sessions: [],
      isRecurring: false,
      featured: false,
      publish: true,
      unlisted: false,
      autoUpgradeOnSellout: false,
    };
  }

  const when = new Date(event.date);
  return {
    title: event.title,
    description: event.description,
    category: categoryValue(event.categoryGroup, event.category),
    imageUrl: event.imageUrl,
    coverImageUrl: event.coverImageUrl ?? '',
    videoAdUrl: event.videoAdUrl ?? '',
    date: when,
    time: `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`,
    ticketReleaseAt: event.ticketReleaseAt ? isoToLocalInput(event.ticketReleaseAt) : '',
    eventType: event.eventType,
    location: event.location,
    country: event.country,
    lat: event.coordinates ? String(event.coordinates.lat) : '',
    lng: event.coordinates ? String(event.coordinates.lng) : '',
    onlineLink: event.onlineLink ?? '',
    streamUrl: event.streamDetails?.streamUrl ?? '',
    replayUrl: event.streamDetails?.replayUrl ?? '',
    replayUntil: event.streamDetails?.replayUntil ? toLocalInput(event.streamDetails.replayUntil) : '',
    chatEnabled: event.streamDetails?.chatEnabled ?? true,
    currency: event.currency,
    ticketTiers: event.ticketTiers.map((tier) => ({
      id: tier.id,
      name: tier.name,
      description: tier.description ?? '',
      price: tier.price,
      quantity: tier.quantity,
      // Absent means fixed, so every tier that predates this is unchanged.
      pricing: tier.pricing ?? ('fixed' as const),
      minPrice: tier.minPrice ?? 0,
      suggestedPrice: tier.suggestedPrice ?? 0,
      visibility: tier.visibility ?? ('public' as const),
      attendeeTypes: tier.attendeeTypes ?? [],
      salesStart: tier.salesStart ? toLocalInput(tier.salesStart) : '',
      salesEnd: tier.salesEnd ? toLocalInput(tier.salesEnd) : '',
      minLoyaltyTier: tier.minLoyaltyTier ?? ('none' as const),
      // Deliberately blank: an existing code is never sent back to the browser. Leaving
      // it empty means "keep what is stored"; typing replaces it.
      accessCode: '',
    })),
    givingEnabled: event.giving?.enabled ?? false,
    givingCharityNumber: event.giving?.charityNumber ?? '',
    givingAppeal: event.giving?.appeal ?? '',
    givingSuggested: (event.giving?.suggested ?? [5, 10, 25]).join(', '),
    seating: (event.seating ?? []).map((section) => ({
      ...section,
      tierId: section.tierId ?? '',
      unavailableSeats: (section.unavailableSeats ?? []).join(', '),
      accessibleSeats: (section.accessibleSeats ?? []).join(', '),
    })),
    zones: (event.zones ?? []).map((z) => ({
      id: z.id,
      name: z.name,
      allowedTierIds: z.allowedTierIds,
      // Back to a string, and `null` becomes empty rather than "null".
      capacity: z.capacity === null || z.capacity === undefined ? '' : String(z.capacity),
      reEntry: z.reEntry,
    })),
    hospitality: (event.hospitality ?? []).map((h) => ({
      id: h.id,
      name: h.name,
      tierId: h.tierId,
      covers: h.covers,
      inclusions: (h.inclusions ?? []).join('\n'),
      depositPercent: h.depositPercent,
      // Back to the `yyyy-mm-dd` a date input needs, from the ISO string on the event.
      balanceDueDate: h.balanceDueDate ? h.balanceDueDate.slice(0, 10) : '',
      zoneId: h.zoneId ?? '',
    })),
    speakers: (event.speakers ?? []).map((s) => ({ ...s, photoUrl: s.photoUrl ?? '' })),
    sessions: (event.sessions ?? []).map((session) => ({
      id: session.id,
      title: session.title,
      description: session.description ?? '',
      start: toLocalInput(session.start),
      end: toLocalInput(session.end),
      track: session.track ?? '',
      location: session.location ?? '',
      speakerNames: (session.speakerNames ?? []).join(', '),
      capacity: session.capacity === null || session.capacity === undefined ? '' : String(session.capacity),
      allowedTierIds: session.allowedTierIds ?? [],
    })),
    sponsors: (event.sponsors ?? []).map((sp) => ({
      name: sp.name,
      logoUrl: sp.logoUrl,
      url: sp.url ?? '',
      code: sp.code ?? '',
    })),
    isRecurring: Boolean(event.recurrence),
    recurrenceFrequency: event.recurrence?.frequency,
    recurrenceEndDate: event.recurrence ? new Date(event.recurrence.endDate) : undefined,
    featured: event.featuredRequested ?? false,
    publish: event.status === 'published',
    unlisted: event.listing === 'unlisted',
    autoUpgradeOnSellout: event.autoUpgradeOnSellout ?? false,
  };
}

export function CreateEventForm({
  profile,
  existingEvent,
}: {
  profile: UserProfile;
  existingEvent?: Event;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [submitting, setSubmitting] = React.useState(false);
  const [dateOpen, setDateOpen] = React.useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: defaultsFor(existingEvent),
  });

  const tiers = useFieldArray({ control: form.control, name: 'ticketTiers' });
  const seating = useFieldArray({ control: form.control, name: 'seating' });
  const zones = useFieldArray({ control: form.control, name: 'zones' });
  const hospitality = useFieldArray({ control: form.control, name: 'hospitality' });
  const speakers = useFieldArray({ control: form.control, name: 'speakers' });
  const sponsors = useFieldArray({ control: form.control, name: 'sponsors' });
  const sessions = useFieldArray({ control: form.control, name: 'sessions' });

  const eventType = form.watch('eventType');

  /*
   * Prefill the stream fields for an existing livestream from the server-only store
   * (event_streams), where they now live instead of on the world-readable event document.
   * defaultsFor() still fills them from the legacy on-event field for events not yet
   * migrated; this overwrites with the canonical server copy whenever one exists.
   */
  React.useEffect(() => {
    if (!existingEvent || existingEvent.eventType !== 'livestream') return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await authedFetch(`/api/events/${existingEvent.id}/stream`);
        if (!res.ok) return;
        const { details } = (await res.json()) as {
          details: {
            streamUrl?: string;
            chatEnabled?: boolean;
            replayUrl?: string;
            replayUntil?: string;
          } | null;
        };
        if (cancelled || !details) return;
        form.setValue('streamUrl', details.streamUrl ?? '');
        form.setValue('chatEnabled', details.chatEnabled ?? true);
        form.setValue('replayUrl', details.replayUrl ?? '');
        form.setValue('replayUntil', details.replayUntil ? toLocalInput(details.replayUntil) : '');
      } catch {
        // Non-fatal: the organiser can re-enter the URL; leave the fields as prefilled.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [existingEvent, form]);

  const isRecurring = form.watch('isRecurring');
  const watchedSeating = form.watch('seating');
  const watchedZones = form.watch('zones');
  const watchedHospitality = form.watch('hospitality');
  const watchedTiers = form.watch('ticketTiers');
  const currency = form.watch('currency');

  /*
   * Coordinates from the venue, rather than from the organiser.
   *
   * Latitude and longitude were two free-text boxes. Almost nobody knows their venue's
   * coordinates, so they were left blank and the event published with no map and no
   * distance search — the only two things those numbers feed.
   *
   * Runs when the venue field loses focus and there is nothing there yet, so the common
   * path costs no interaction at all; the button re-runs it after a correction, and
   * either can be overridden by simply typing over the result.
   */
  /*
   * The AI draft.
   *
   * The platform has advertised AI help with event creation since the gateway landed,
   * and the only task behind the claim wrote ad copy for events that already existed.
   * This is the missing half: describe the event in a sentence or two, and the form
   * below fills in — title, description, category, tiers — every field still editable,
   * nothing saved until the organiser submits. The model proposes; the organiser
   * decides; the server-side tier validation treats the result exactly like typed input.
   */
  const [aiBrief, setAiBrief] = React.useState('');
  const [aiDrafting, setAiDrafting] = React.useState(false);

  const draftWithAi = async () => {
    if (aiBrief.trim().length < 10) {
      toast({ variant: 'destructive', title: 'Describe the event first', description: 'A sentence or two is enough.' });
      return;
    }
    setAiDrafting(true);
    try {
      const response = await authedFetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          task: 'event-draft',
          input: {
            brief: aiBrief,
            categories: CATEGORY_GROUPS.flatMap((g) => g.categories),
            eventType: form.getValues('eventType') === 'livestream' ? 'online' : form.getValues('eventType'),
            currency: form.getValues('currency'),
          },
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'The draft could not be generated.');

      const draft = body.result ?? body;
      form.setValue('title', draft.title, { shouldDirty: true });
      form.setValue('description', draft.description, { shouldDirty: true });

      const group = CATEGORY_GROUPS.find((g) => g.categories.includes(draft.category));
      if (group) {
        form.setValue('category', categoryValue(group.label, draft.category), { shouldDirty: true });
      }

      // Replace, not append: the default seed tier is a placeholder, and appending to it
      // would leave "General Admission £25 × 200" nobody asked for at the top.
      tiers.replace(
        draft.tiers.map((tier: { name: string; price: number; quantity: number; description?: string }, index: number) => ({
          id: `tier-${index + 1}`,
          name: tier.name,
          description: tier.description ?? '',
          price: tier.price,
          quantity: tier.quantity,
          pricing: 'fixed' as const,
          minPrice: 0,
          suggestedPrice: 0,
          visibility: 'public' as const,
          accessCode: '',
          salesStart: '',
          salesEnd: '',
          minLoyaltyTier: 'none' as const,
        }))
      );

      toast({ title: 'Draft filled in', description: 'Everything below is editable — check the prices before publishing.' });
    } catch (error) {
      toast({ variant: 'destructive', title: 'Could not draft the event', description: describeError(error) });
    } finally {
      setAiDrafting(false);
    }
  };

  const [geocoding, setGeocoding] = React.useState(false);
  const [geocodeNote, setGeocodeNote] = React.useState<string | null>(null);

  const lookUpVenue = React.useCallback(
    async (options: { overwrite: boolean }) => {
      const address = (form.getValues('location') ?? '').trim();
      if (address.length < 3) return;

      if (!options.overwrite && form.getValues('lat') && form.getValues('lng')) return;

      setGeocoding(true);
      setGeocodeNote(null);
      try {
        const response = await authedFetch('/api/geocode', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ address, country: form.getValues('country') ?? '' }),
        });
        const data = await response.json();

        if (data.ok && data.found) {
          // Six decimals is roughly 10cm — far past what a venue pin needs, and it keeps
          // the field readable rather than showing fifteen digits of float noise.
          form.setValue('lat', String(Number(data.lat).toFixed(6)), { shouldDirty: true });
          form.setValue('lng', String(Number(data.lng).toFixed(6)), { shouldDirty: true });
          setGeocodeNote(`Matched ${data.formatted}`);
        } else if (data.ok) {
          setGeocodeNote('No match for that venue. Add the city, or enter the coordinates yourself.');
        } else {
          setGeocodeNote(data.error ?? 'Address lookup is unavailable.');
        }
      } catch {
        // Never fatal. The fields stay editable and the event can still be published.
        setGeocodeNote('Address lookup is unavailable. You can enter the coordinates yourself.');
      } finally {
        setGeocoding(false);
      }
    },
    [form]
  );

  const onSubmit = async (values: FormValues) => {
    setSubmitting(true);
    try {
      const [hours, minutes] = values.time.split(':').map(Number);
      const when = new Date(values.date);
      when.setHours(hours, minutes, 0, 0);

      const { group, category } = parseCategoryValue(values.category);
      const cheapest = Math.min(...values.ticketTiers.map((t) => t.price));

      const payload: Omit<Event, 'id' | 'createdAt'> = {
        title: values.title,
        description: values.description,
        category,
        categoryGroup: group,
        imageUrl: values.imageUrl || eventImageSeed(values.title),
        // Empty string, not undefined: Firestore refuses undefined values, and '' falls
        // back to imageUrl everywhere the cover is read.
        coverImageUrl: values.coverImageUrl || '',
        // The promo video for the homepage spotlight strip. '' rather than undefined for
        // the same Firestore reason; the strip plays it only when a Spotlight placement
        // is active and falls back to the cover image when it is blank.
        videoAdUrl: values.videoAdUrl || '',
        // Held ticket release. '' (not undefined) when off — the display gate reads any
        // falsy value as "usable now"; a set value is stored as an absolute ISO instant.
        ticketReleaseAt: values.ticketReleaseAt ? new Date(values.ticketReleaseAt).toISOString() : '',
        date: when.toISOString(),
        eventType: values.eventType,
        location: values.eventType === 'physical' ? (values.location ?? '') : 'Online',
        country: values.country ?? 'United Kingdom',
        coordinates:
          values.eventType === 'physical' && values.lat && values.lng
            ? { lat: Number(values.lat), lng: Number(values.lng) }
            : undefined,
        onlineLink: values.eventType === 'online' ? values.onlineLink || undefined : undefined,
        // Stream details are NOT written to the event document (it is world-readable once
        // published, which would leak the stream URL). They are saved separately, after the
        // event is created/updated, to the server-only event_streams collection via
        // POST /api/events/[id]/stream — see the submit handler below.
        price: Number.isFinite(cheapest) ? cheapest : 0,
        currency: values.currency,
        ticketTiers: values.ticketTiers.map((tier) => ({
          id: tier.id,
          name: tier.name,
          description: tier.description || undefined,
                ...(tier.attendeeTypes && tier.attendeeTypes.length > 0
                  ? { attendeeTypes: tier.attendeeTypes }
                  : {}),
          // On a `choose` tier the stored price is the floor, so every existing
          // "from £x" display, the catalogue lead price and the seat map keep working
          // without knowing pay-what-you-want exists. What is charged is resolved
          // server-side from `pricing` and `minPrice`.
          price: tier.pricing === 'choose' ? tier.minPrice : tier.price,
          quantity: tier.quantity,
          sold: 0,
          ...(tier.pricing === 'choose'
            ? {
                pricing: 'choose' as const,
                minPrice: tier.minPrice,
                suggestedPrice: tier.suggestedPrice || undefined,
              }
            : {}),
          ...(tier.visibility === 'hidden' ? { visibility: 'hidden' as const } : {}),
          ...(tier.salesStart ? { salesStart: new Date(tier.salesStart).toISOString() } : {}),
          ...(tier.salesEnd ? { salesEnd: new Date(tier.salesEnd).toISOString() } : {}),
          ...(tier.minLoyaltyTier !== 'none' ? { minLoyaltyTier: tier.minLoyaltyTier } : {}),
        })),
        /*
         * Fundraising. Only written when it is on, so an event that never asked for
         * donations carries no giving block at all rather than a disabled one.
         */
        ...(values.givingEnabled
          ? {
              giving: {
                enabled: true,
                ...(values.givingCharityNumber?.trim()
                  ? { charityNumber: values.givingCharityNumber.trim() }
                  : {}),
                ...(values.givingAppeal?.trim() ? { appeal: values.givingAppeal.trim() } : {}),
                suggested: (values.givingSuggested ?? '')
                  .split(/[,\s]+/)
                  .map((n) => Number(n))
                  .filter((n) => Number.isFinite(n) && n > 0)
                  .slice(0, 4),
              },
            }
          : { giving: { enabled: false } }),
        seating:
          values.seating.length > 0
            ? values.seating.map((section) => ({
                id: section.id,
                name: section.name,
                color: section.color,
                price: section.price,
                startRow: section.startRow,
                rows: section.rows,
                seatsPerRow: section.seatsPerRow,
                ...(section.tierId ? { tierId: section.tierId } : {}),
                ...(section.shape && section.shape !== 'straight'
                  ? { shape: section.shape, curveDegrees: section.curveDegrees }
                  : {}),
                ...(section.preventOrphans ? { preventOrphans: true } : {}),
                // Only written when the room actually has a shape: an empty array would
                // turn every rectangle into an irregular map holding no seats.
                ...(section.rowSpec && section.rowSpec.length > 0
                  ? { rowSpec: section.rowSpec }
                  : {}),
                ...(parseSeatList(section.unavailableSeats).length > 0
                  ? { unavailableSeats: parseSeatList(section.unavailableSeats) }
                  : {}),
                ...(parseSeatList(section.accessibleSeats).length > 0
                  ? { accessibleSeats: parseSeatList(section.accessibleSeats) }
                  : {}),
                // Floor-plan positions, only when the organiser actually dragged something.
                ...(section.seatCoords && Object.keys(section.seatCoords).length > 0
                  ? { seatCoords: section.seatCoords }
                  : {}),
              }))
            : undefined,
        zones:
          values.zones.length > 0
            ? values.zones.map((z) => ({
                id: z.id,
                name: z.name,
                allowedTierIds: z.allowedTierIds,
                // Empty means uncapped. Occupancy is owned by the door and is never
                // written from here — sending it would reset a live count mid-event.
                capacity: z.capacity?.trim() ? Number(z.capacity) : null,
                reEntry: z.reEntry,
              }))
            : undefined,
        hospitality:
          values.hospitality.length > 0
            ? values.hospitality.map((h) => ({
                id: h.id,
                name: h.name,
                tierId: h.tierId,
                covers: h.covers,
                inclusions: h.inclusions
                  .split('\n')
                  .map((line) => line.trim())
                  .filter(Boolean),
                depositPercent: h.depositPercent,
                balanceDueDate: h.balanceDueDate
                  ? new Date(h.balanceDueDate).toISOString()
                  : undefined,
                zoneId: h.zoneId || undefined,
              }))
            : undefined,
        capacity: values.ticketTiers.reduce((sum, tier) => sum + tier.quantity, 0),
        organizerId: profile.uid,
        organizerName: profile.companyName ?? profile.fullName,
        organizerLogoUrl: profile.logoUrl,
        sessions:
          values.sessions.length > 0
            ? values.sessions.map((session) => ({
                id: session.id,
                title: session.title,
                ...(session.description ? { description: session.description } : {}),
                start: new Date(session.start).toISOString(),
                end: new Date(session.end).toISOString(),
                ...(session.track ? { track: session.track } : {}),
                ...(session.location ? { location: session.location } : {}),
                ...(session.speakerNames
                  ? {
                      speakerNames: session.speakerNames
                        .split(',')
                        .map((n) => n.trim())
                        .filter(Boolean),
                    }
                  : {}),
                // Empty means no limit. `registered` is owned by the booking transaction
                // and is never written from here — sending it would reset a live count.
                capacity: session.capacity?.trim() ? Number(session.capacity) : null,
                allowedTierIds: session.allowedTierIds,
              }))
            : undefined,
        sponsors:
          values.sponsors.length > 0
            ? values.sponsors.map((sp) => ({
                name: sp.name,
                logoUrl: sp.logoUrl,
                ...(sp.url ? { url: sp.url } : {}),
                ...(sp.code ? { code: sp.code.toUpperCase() } : {}),
              }))
            : undefined,
        speakers:
          values.speakers.length > 0
            ? values.speakers.map((s) => ({ ...s, photoUrl: s.photoUrl || undefined }))
            : undefined,
        recurrence:
          values.isRecurring && values.recurrenceEndDate
            ? {
                frequency: values.recurrenceFrequency ?? 'weekly',
                endDate: values.recurrenceEndDate.toISOString(),
              }
            : undefined,
        /*
         * A request, not the placement itself.
         *
         * This used to write `featured: values.featured` — the exact field the homepage
         * queries — so ticking a checkbox labelled "billed on approval" granted the
         * placement instantly, free, with nobody approving anything. The organiser form
         * can now only raise its hand; `featured` is set by a superuser from the
         * operations screen, and `firestore.rules` refuses it from anyone else.
         */
        featuredRequested: values.featured,
        listing: values.unlisted ? ('unlisted' as const) : ('public' as const),
        autoUpgradeOnSellout: values.autoUpgradeOnSellout,
        // Organisers self-approve: publishing is theirs to control, subject to
        // their account being approved at the platform level.
        status: values.publish ? 'published' : 'draft',
      };

      const eventId = existingEvent
        ? (await updateEvent(existingEvent.id, payload), existingEvent.id)
        : await createEvent(payload);

      /*
       * Access codes go to the server separately, never onto the event document.
       * Published events are readable by anyone, so a code stored there — hashed or not —
       * is a short secret sitting in public data.
       *
       * A blank field means "keep what is stored", so an organiser editing the date does
       * not silently wipe the code their partners are already using.
       */
      const codes: Record<string, string> = {};
      for (const tier of values.ticketTiers) {
        if (tier.visibility === 'hidden' && tier.accessCode?.trim()) {
          codes[tier.id] = tier.accessCode.trim();
        }
      }
      if (Object.keys(codes).length > 0) {
        const response = await authedFetch(`/api/events/${eventId}/access`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ codes }),
        });
        if (!response.ok) {
          // The event saved; the code did not. Said out loud rather than swallowed —
          // a hidden tier with no working code is a tier nobody can buy.
          toast({
            variant: 'destructive',
            title: 'Event saved, access code was not',
            description: 'Open the event again and re-enter the code.',
          });
        }
      }

      /*
       * Stream details go to the server too, never onto the event document — the event is
       * world-readable once published, so a stream URL on it could be read directly without
       * a ticket. The server (event_streams, Admin SDK) is the only place it lives, and the
       * route re-checks event ownership and validates the URL scheme.
       */
      if (values.eventType === 'livestream') {
        const response = await authedFetch(`/api/events/${eventId}/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            streamUrl: values.streamUrl ?? '',
            chatEnabled: values.chatEnabled,
            ...(values.replayUrl ? { replayUrl: values.replayUrl } : {}),
            ...(values.replayUntil
              ? { replayUntil: new Date(values.replayUntil).toISOString() }
              : {}),
          }),
        });
        if (!response.ok) {
          // The event saved; the stream did not. Say so — a livestream event with no stored
          // URL is one whose ticket holders reach a dead player.
          toast({
            variant: 'destructive',
            title: 'Event saved, stream details were not',
            description: 'Open the event again and re-enter the stream URL (it must be https).',
          });
        }
      }

      toast({
        title: existingEvent ? 'Event updated' : 'Event created',
        description: values.title,
      });
      router.push('/dashboard/organiser/events');
    } catch (error) {
      toast({
        variant: 'destructive',
        title: existingEvent ? 'Could not update event' : 'Could not create event',
        description: error instanceof Error ? error.message : 'Please try again.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
        {!existingEvent && (
          <Card className="border-primary/40">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-primary" /> Start with AI
              </CardTitle>
              <CardDescription>
                Describe the event in a sentence or two and the form is filled in for you —
                title, description, category and ticket tiers. Everything stays editable and
                nothing is saved until you submit.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea
                rows={2}
                placeholder="A rooftop Afrobeats night in Kinshasa for young professionals, about 300 people, VIP tables and general entry…"
                value={aiBrief}
                onChange={(event) => setAiBrief(event.target.value)}
              />
              <Button type="button" variant="royal" onClick={draftWithAi} disabled={aiDrafting}>
                {aiDrafting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {aiDrafting ? 'Drafting…' : 'Draft it for me'}
              </Button>
            </CardContent>
          </Card>
        )}

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Event details</CardTitle>
            <CardDescription>What it is, when it happens and who it is for.</CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="title"
              render={({ field }) => (
                <FormItem className="sm:col-span-2">
                  <FormLabel>Title</FormLabel>
                  <FormControl>
                    <Input placeholder="Royal Night Live — Wembley Stadium" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem className="sm:col-span-2">
                  <FormLabel>Description</FormLabel>
                  <FormControl>
                    <Textarea rows={5} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="category"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Category</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue placeholder="Choose a category" />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent className="max-h-80">
                      {CATEGORY_GROUPS.map((group) => (
                        <SelectGroup key={group.label}>
                          <SelectLabel>{group.label}</SelectLabel>
                          {group.categories.map((category) => {
                            // Composite key/value — "Festivals" and "Workshops" each
                            // appear under two groups.
                            const scoped = categoryValue(group.label, category);
                            return (
                              <SelectItem key={scoped} value={scoped}>
                                {category}
                              </SelectItem>
                            );
                          })}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="imageUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Event picture</FormLabel>
                  <div className="flex flex-wrap items-center gap-3">
                    {field.value ? (
                      // A pasted URL can be any host, and the optimiser only accepts hosts
                      // on its allowlist — a plain <img> is what shows a thumbnail either way.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={field.value}
                        alt=""
                        className="h-16 w-28 rounded-md border border-border object-cover"
                      />
                    ) : null}
                    <MediaPicker
                      organiserId={profile.uid}
                      value={field.value}
                      onChange={(url) => field.onChange(url)}
                    />
                    {field.value ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => field.onChange('')}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                  <FormControl>
                    <Input placeholder="…or paste an image URL" {...field} />
                  </FormControl>
                  <FormDescription>
                    Shown on cards, search results and the ticket itself. Leave blank to
                    auto-generate a placeholder.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="coverImageUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Cover picture (optional)</FormLabel>
                  <div className="flex flex-wrap items-center gap-3">
                    {field.value ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={field.value}
                        alt=""
                        className="h-12 w-40 rounded-md border border-border object-cover"
                      />
                    ) : null}
                    <MediaPicker
                      organiserId={profile.uid}
                      value={field.value}
                      onChange={(url) => field.onChange(url)}
                    />
                    {field.value ? (
                      <Button type="button" variant="ghost" size="sm" onClick={() => field.onChange('')}>
                        Remove
                      </Button>
                    ) : null}
                  </div>
                  <FormControl>
                    <Input placeholder="…or paste an image URL" {...field} />
                  </FormControl>
                  <FormDescription>
                    The wide banner across the top of your event page. A landscape image
                    works best; leave blank to use the event picture there too.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="videoAdUrl"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Promo video (optional)</FormLabel>
                  <FormControl>
                    <VideoAdPicker
                      organiserId={profile.uid}
                      value={field.value}
                      onChange={(url) => field.onChange(url)}
                    />
                  </FormControl>
                  <FormDescription>
                    A short clip that plays in the homepage “In the spotlight” strip while a
                    Spotlight placement is active. Without a placement it stays off; without
                    a video the strip shows your event picture.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="date"
              render={({ field }) => (
                <FormItem className="flex flex-col">
                  <FormLabel>Date</FormLabel>
                  <Popover open={dateOpen} onOpenChange={setDateOpen}>
                    <PopoverTrigger asChild>
                      <FormControl>
                        <Button type="button" variant="outline" className="justify-start font-normal">
                          <CalendarIcon className="h-4 w-4" />
                          {field.value ? field.value.toDateString() : 'Select a date'}
                        </Button>
                      </FormControl>
                    </PopoverTrigger>
                    <PopoverContent className="p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={field.value}
                        onSelect={(date) => {
                          field.onChange(date);
                          setDateOpen(false);
                        }}
                        disabled={{ before: new Date() }}
                      />
                    </PopoverContent>
                  </Popover>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="time"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Start time</FormLabel>
                  <FormControl>
                    <Input type="time" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="ticketReleaseAt"
              render={({ field }) => (
                <FormItem className="sm:col-span-2">
                  <FormLabel>Hold ticket release until (optional)</FormLabel>
                  <FormControl>
                    <Input type="datetime-local" {...field} />
                  </FormControl>
                  <FormDescription>
                    Buyers pay now and get a purchase confirmation; the scannable ticket
                    appears on this date. Leave blank to release tickets immediately. Must be
                    at least 7 days before the event.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Format &amp; location</CardTitle>
            <CardDescription>
              Physical events appear in nearby-events search; online and live stream events appear
              under their own filters.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <FormField
              control={form.control}
              name="eventType"
              render={({ field }) => (
                <FormItem className="sm:col-span-2">
                  <FormLabel>Event type</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value="physical">Physical venue</SelectItem>
                      <SelectItem value="online">Online</SelectItem>
                      <SelectItem value="livestream">Live stream</SelectItem>
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />

            {eventType === 'physical' && (
              <>
                <FormField
                  control={form.control}
                  name="location"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Venue</FormLabel>
                      <div className="flex gap-2">
                        <FormControl>
                          <Input
                            placeholder="Symphony Hall, Birmingham"
                            {...field}
                            onBlur={(event) => {
                              field.onBlur();
                              void lookUpVenue({ overwrite: false });
                              event.stopPropagation();
                            }}
                          />
                        </FormControl>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={geocoding}
                          onClick={() => void lookUpVenue({ overwrite: true })}
                        >
                          {geocoding ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            <MapPin className="h-4 w-4" />
                          )}
                          <span className="ml-2 hidden sm:inline">Find</span>
                        </Button>
                      </div>
                      <FormDescription>
                        {geocodeNote ?? 'The coordinates below are filled in from this.'}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="country"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Country</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Select a country" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent className="max-h-72">
                          {COUNTRIES.map((country) => (
                            <SelectItem key={country} value={country}>
                              {country}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="lat"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Latitude</FormLabel>
                      <FormControl>
                        <Input placeholder="52.4796" {...field} />
                      </FormControl>
                      <FormDescription>Powers the map and distance search.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="lng"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Longitude</FormLabel>
                      <FormControl>
                        <Input placeholder="-1.9106" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </>
            )}

            {eventType === 'online' && (
              <FormField
                control={form.control}
                name="onlineLink"
                render={({ field }) => (
                  <FormItem className="sm:col-span-2">
                    <FormLabel>Joining link</FormLabel>
                    <FormControl>
                      <Input placeholder="https://meet.example.com/…" {...field} />
                    </FormControl>
                    <FormDescription>Sent to attendees with their ticket.</FormDescription>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {eventType === 'livestream' && (
              <>
                <FormField
                  control={form.control}
                  name="streamUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Stream URL (RTMP/HLS)</FormLabel>
                      <FormControl>
                        <Input placeholder="rtmp://ingest.example.com/live" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {/* The stream key was removed: the platform never used it, and storing a
                    broadcast credential on a world-readable event document was a leak with no
                    purpose. The organiser keeps it on their own streaming service. */}
                <FormField
                  control={form.control}
                  name="replayUrl"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Replay URL (optional)</FormLabel>
                      <FormControl>
                        <Input placeholder="https://…" {...field} />
                      </FormControl>
                      <FormDescription>
                        Shown to ticket holders after the event instead of the live embed.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="replayUntil"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Replay available until (optional)</FormLabel>
                      <FormControl>
                        <Input type="datetime-local" {...field} />
                      </FormControl>
                      <FormDescription>Blank means indefinitely.</FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="chatEnabled"
                  render={({ field }) => (
                    <FormItem className="flex flex-col justify-center sm:col-span-2">
                      <FormLabel>Live chat</FormLabel>
                      <div className="flex items-center gap-2">
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} />
                        </FormControl>
                        <span className="text-sm text-muted-foreground">
                          {field.value ? 'Ticket holders can chat during the stream' : 'Chat off'}
                        </span>
                      </div>
                    </FormItem>
                  )}
                />

                {/*
                  The limit, said before they rely on it rather than after somebody shares the
                  link. Being straight about this is cheaper than a support conversation on the
                  night of a paid stream.
                */}
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  Only ticket holders receive the stream address — it is never in a page a
                  non-holder can load. It cannot stop a holder forwarding the link; that needs
                  signed playback URLs from a streaming provider, which we do not use. We count
                  how many places each ticket opens the stream from, so unusual sharing is visible.
                </p>
              </>
            )}
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Tickets</CardTitle>
            <CardDescription>
              Early bird, general, VIP, hospitality — as many tiers as you need.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              control={form.control}
              name="currency"
              render={({ field }) => (
                <FormItem className="max-w-[12rem]">
                  <FormLabel>Currency</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent className="max-h-72">
                      {CURRENCY_OPTIONS.map((currencyOption) => (
                        <SelectItem key={currencyOption.code} value={currencyOption.code}>
                          {currencyOption.code} — {currencyOption.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {/*
                    Named rather than silent. The code chosen here is what the payment
                    rail is asked to charge, and Stripe does not cover every ISO 4217
                    currency — CDF among them — so an organiser pricing in Congolese
                    Francs needs to know before they publish that cards will not settle
                    it, not after a buyer's card is declined at checkout.
                  */}
                  {!SETTLEABLE_BY_STRIPE.has(field.value) ? (
                    <FormDescription className="text-amber-600 dark:text-amber-500">
                      Cards cannot settle {field.value}. Tickets priced in it must be paid
                      through mobile money.
                    </FormDescription>
                  ) : null}
                  <FormMessage />
                </FormItem>
              )}
            />

            {tiers.fields.map((field, index) => (
              <div key={field.id} className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-4">
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.name`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Tier name</FormLabel>
                      <FormControl>
                        <Input {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.price`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Price ({currency})</FormLabel>
                      <FormControl>
                        <Input type="number" min={0} step="0.01" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.quantity`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Quantity</FormLabel>
                      <FormControl>
                        <Input type="number" min={1} {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.description`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-3">
                      <FormLabel>Description (optional)</FormLabel>
                      <FormControl>
                        <Input {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/*
                  Pay what you want. A donation, an offering and a wedding contribution
                  are the same shape: the giver decides. Forcing that into a priced tier
                  makes them choose between the amount they meant and the amount on the
                  button, and the platform loses the difference either way.
                */}
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.pricing`}
                  render={({ field: f }) => (
                    <FormItem className="flex flex-col justify-center sm:col-span-4">
                      <div className="flex items-center gap-2">
                        <FormControl>
                          <Switch
                            checked={f.value === 'choose'}
                            onCheckedChange={(on) => f.onChange(on ? 'choose' : 'fixed')}
                          />
                        </FormControl>
                        <span className="text-sm">
                          {f.value === 'choose'
                            ? 'The buyer chooses what to pay'
                            : 'Fixed price'}
                        </span>
                      </div>
                    </FormItem>
                  )}
                />

                {/*
                  A members' presale. Combined with the window above this is the real
                  thing: opens early, and only to people who have actually been before.
                */}
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.minLoyaltyTier`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-4">
                      <FormLabel>Who may buy it</FormLabel>
                      <Select onValueChange={f.onChange} value={f.value}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="none">Anyone</SelectItem>
                          <SelectItem value="member">
                            Been to one of my events before
                          </SelectItem>
                          <SelectItem value="regular">
                            Been to four, or holds a season pass
                          </SelectItem>
                          <SelectItem value="patron">Been to ten</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription className="text-xs">
                        Checked against their real attendance with you when they pay, not just
                        hidden on the page. Loyalty is per organiser — your regulars, not
                        somebody else&rsquo;s.
                      </FormDescription>
                    </FormItem>
                  )}
                />

                {/*
                  Sales window. A presale is not a separate product — it is an early tier
                  that opens sooner and closes when the general one starts, so it sells,
                  counts and reconciles exactly like everything else.
                */}
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.salesStart`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>On sale from (optional)</FormLabel>
                      <FormControl>
                        <Input type="datetime-local" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.salesEnd`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Until (optional)</FormLabel>
                      <FormControl>
                        <Input type="datetime-local" {...f} />
                      </FormControl>
                      <FormDescription className="text-xs">
                        Your local time. Enforced when the card is charged, not just on the
                        page.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {/*
                  Hidden tiers: a corporate rate, a partner allocation, an artist guest
                  list. The switch hides it on the page; the code is what actually stops
                  it being bought, and that is enforced server-side at checkout.
                */}
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.visibility`}
                  render={({ field: f }) => (
                    <FormItem className="flex flex-col justify-center sm:col-span-4">
                      <div className="flex items-center gap-2">
                        <FormControl>
                          <Switch
                            checked={f.value === 'hidden'}
                            onCheckedChange={(on) => f.onChange(on ? 'hidden' : 'public')}
                          />
                        </FormControl>
                        <span className="text-sm">
                          {f.value === 'hidden'
                            ? 'Hidden — needs an access code'
                            : 'Visible to everyone'}
                        </span>
                      </div>
                    </FormItem>
                  )}
                />

                {watchedTiers[index]?.visibility === 'hidden' && (
                  <FormField
                    control={form.control}
                    name={`ticketTiers.${index}.accessCode`}
                    render={({ field: f }) => (
                      <FormItem className="sm:col-span-4">
                        <FormLabel>Access code</FormLabel>
                        <FormControl>
                          <Input placeholder="BOARD2026" autoComplete="off" {...f} />
                        </FormControl>
                        <FormDescription className="text-xs">
                          Spaces and capitals are ignored. Stored where no browser can read
                          it, so leave this blank to keep the code you already set. Anyone
                          reading the raw event data can still see that a hidden tier exists
                          and what it costs — the code stops them buying it, not seeing it.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}

                {watchedTiers[index]?.pricing === 'choose' && (
                  <>
                    <FormField
                      control={form.control}
                      name={`ticketTiers.${index}.minPrice`}
                      render={({ field: f }) => (
                        <FormItem className="sm:col-span-2">
                          <FormLabel>Minimum ({currency})</FormLabel>
                          <FormControl>
                            <Input type="number" min={0} step="0.01" {...f} />
                          </FormControl>
                          <FormDescription className="text-xs">
                            Enforced on the server. Zero genuinely allows nothing, which is a
                            valid choice for a free service with an optional collection.
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`ticketTiers.${index}.suggestedPrice`}
                      render={({ field: f }) => (
                        <FormItem className="sm:col-span-2">
                          <FormLabel>Suggested ({currency})</FormLabel>
                          <FormControl>
                            <Input type="number" min={0} step="0.01" {...f} />
                          </FormControl>
                          <FormDescription className="text-xs">
                            Pre-filled on the event page. Never enforced — a suggestion that
                            cannot be changed is a price.
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </>
                )}
                <FormField
                  control={form.control}
                  name={`ticketTiers.${index}.attendeeTypes`}
                  render={({ field: f }) => {
                    const types = f.value ?? [];
                    return (
                      <FormItem className="sm:col-span-4">
                        <FormLabel>Attendee prices (optional)</FormLabel>
                        <FormDescription className="text-xs">
                          Adult, Child, Student — each at its own price, all sharing this
                          tier&apos;s capacity, bought together in one payment. Leave empty for
                          a single-price tier.
                        </FormDescription>
                        {types.map((type, typeIndex) => (
                          <div key={type.id} className="flex flex-wrap items-center gap-2">
                            <Input
                              placeholder="Adult"
                              value={type.name}
                              onChange={(event) =>
                                f.onChange(
                                  types.map((t, i) =>
                                    i === typeIndex ? { ...t, name: event.target.value } : t
                                  )
                                )
                              }
                            />
                            <Input
                              type="number"
                              min={0}
                              step="0.01"
                              className="w-32"
                              placeholder="10.00"
                              value={type.price}
                              onChange={(event) =>
                                f.onChange(
                                  types.map((t, i) =>
                                    i === typeIndex
                                      ? { ...t, price: Number(event.target.value) }
                                      : t
                                  )
                                )
                              }
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={() => f.onChange(types.filter((_, i) => i !== typeIndex))}
                              aria-label={`Remove ${type.name || 'type'}`}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                            {/*
                              docs/25 §20. "Needs an accompanying type" makes four Child
                              tickets with no Adult refuse at checkout, server-side; the
                              ratio caps how many one companion covers. Companions are
                              the types not themselves needing one.
                            */}
                            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                              <Checkbox
                                checked={type.needsCompanion ?? false}
                                onCheckedChange={(checked) =>
                                  f.onChange(
                                    types.map((t, i) =>
                                      i === typeIndex
                                        ? { ...t, needsCompanion: checked === true }
                                        : t
                                    )
                                  )
                                }
                              />
                              needs adult
                            </label>
                            {type.needsCompanion ? (
                              <Input
                                type="number"
                                min={0}
                                max={20}
                                className="w-20"
                                placeholder="max ea."
                                title="How many of this type one companion may bring. Empty = no limit."
                                value={type.maxPerCompanion ?? ''}
                                onChange={(event) =>
                                  f.onChange(
                                    types.map((t, i) =>
                                      i === typeIndex
                                        ? {
                                            ...t,
                                            maxPerCompanion: event.target.value
                                              ? Number(event.target.value)
                                              : undefined,
                                          }
                                        : t
                                    )
                                  )
                                }
                              />
                            ) : null}
                            {/* Loud, because this is exactly how a priced event once
                                sold for nothing: a type at £0.00 IS the price for
                                anyone who picks it, whatever the tier says above. */}
                            {Number(type.price) === 0 &&
                            Number(watchedTiers[index]?.price) > 0 ? (
                              <p className="w-full text-xs font-medium text-amber-600 dark:text-amber-500">
                                {type.name || 'This type'} is FREE — buyers choosing it pay
                                nothing, regardless of the tier price. Set a price unless
                                that is deliberate.
                              </p>
                            ) : null}
                          </div>
                        ))}
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            f.onChange([
                              ...types,
                              {
                                id: `type-${types.length + 1}-${index}`,
                                name: types.length === 0 ? 'Adult' : '',
                                // Every row seeds from the tier's own price. Rows after
                                // the first used to default to £0.00 — and a type priced
                                // zero silently replaces the tier price at checkout, so
                                // one untouched field sold a priced event for nothing.
                                // Free types (Under-5s) are made free deliberately, not
                                // by omission.
                                price: Number(watchedTiers[index]?.price) || 0,
                              },
                            ])
                          }
                        >
                          <PlusCircle className="h-4 w-4" /> Add attendee type
                        </Button>
                        <FormMessage />
                      </FormItem>
                    );
                  }}
                />

                <div className="flex items-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => tiers.remove(index)}
                    disabled={tiers.fields.length === 1}
                    aria-label="Remove tier"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                {/* Shown while they type the price, because "£50 stays £50" contradicts
                    what every other platform has taught them to expect. */}
                <div className="sm:col-span-4 rounded-md bg-secondary/50 p-3">
                  <TierEconomics
                    price={Number(form.watch(`ticketTiers.${index}.price`)) || 0}
                    currency={currency}
                  />
                </div>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() =>
                tiers.append({
                  id: `tier-${tiers.fields.length + 1}-${Date.now()}`,
                  name: '',
                  description: '',
                  price: 0,
                  quantity: 100,
                  pricing: 'fixed',
                  minPrice: 0,
                  suggestedPrice: 0,
                  visibility: 'public',
                  accessCode: '',
                  salesStart: '',
                  salesEnd: '',
                  minLoyaltyTier: 'none',
                })
              }
            >
              <PlusCircle className="h-4 w-4" /> Add ticket tier
            </Button>
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Venue zones</CardTitle>
            <CardDescription>
              Doors inside the venue. A zone admits only the ticket types you assign to it,
              holds only as many people as you allow, and can refuse re-entry. Leave this
              empty if the event has one gate.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {zones.fields.map((field, index) => (
              <div key={field.id} className="space-y-3 rounded-lg border border-border p-4">
                <div className="grid gap-3 sm:grid-cols-3">
                  <FormField
                    control={form.control}
                    name={`zones.${index}.name`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Zone name</FormLabel>
                        <FormControl>
                          <Input placeholder="VIP lounge" {...f} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`zones.${index}.capacity`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Capacity</FormLabel>
                        <FormControl>
                          <Input type="number" min={1} placeholder="Uncapped" {...f} />
                        </FormControl>
                        <FormDescription className="text-xs">
                          Blank means no limit. The door counts who is inside now.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`zones.${index}.reEntry`}
                    render={({ field: f }) => (
                      <FormItem className="flex flex-col justify-center">
                        <FormLabel>Re-entry</FormLabel>
                        <div className="flex items-center gap-2">
                          <FormControl>
                            <Switch checked={f.value} onCheckedChange={f.onChange} />
                          </FormControl>
                          <span className="text-sm text-muted-foreground">
                            {f.value ? 'Can leave and return' : 'One entry only'}
                          </span>
                        </div>
                      </FormItem>
                    )}
                  />
                </div>

                {/*
                  Checkboxes rather than a multi-select, because the consequence of
                  getting this wrong is somebody refused at a door. All of it has to be
                  visible at once, not behind a dropdown.
                */}
                <FormField
                  control={form.control}
                  name={`zones.${index}.allowedTierIds`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Ticket types this door admits</FormLabel>
                      <div className="flex flex-wrap gap-2">
                        {watchedTiers.map((tier) => {
                          const checked = f.value.includes(tier.id);
                          return (
                            <button
                              key={tier.id}
                              type="button"
                              onClick={() =>
                                f.onChange(
                                  checked
                                    ? f.value.filter((id: string) => id !== tier.id)
                                    : [...f.value, tier.id]
                                )
                              }
                              className={cn(
                                'rounded-full border px-3 py-1 text-xs transition-colors',
                                checked
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border text-muted-foreground hover:border-primary/40'
                              )}
                            >
                              {tier.name || 'Unnamed tier'}
                            </button>
                          );
                        })}
                      </div>
                      <FormDescription className="text-xs">
                        {f.value.length === 0
                          ? 'None selected — this door admits every ticket type, like a main gate.'
                          : `Only these ${f.value.length} will be let in. Everything else is refused.`}
                      </FormDescription>
                    </FormItem>
                  )}
                />

                <Button type="button" variant="outline" size="sm" onClick={() => zones.remove(index)}>
                  <Trash2 className="h-4 w-4" /> Remove zone
                </Button>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() =>
                zones.append({
                  id: `zone-${zones.fields.length + 1}-${Date.now()}`,
                  name: '',
                  allowedTierIds: [],
                  capacity: '',
                  reEntry: true,
                })
              }
            >
              <PlusCircle className="h-4 w-4" /> Add zone
            </Button>

            {watchedZones.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Scan for a zone from the check-in page by choosing it at the door. A zone scan
                checks the ticket may be in that room — it does not use the ticket up, so
                someone can step out and come back where you allow it.
              </p>
            )}
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Hospitality packages</CardTitle>
            <CardDescription>
              Tables sold whole, with what is included, named guests, and a deposit now if you
              want one. A package is priced from one of your ticket types — the table takes
              that many places out of it — so hospitality and tickets never disagree about how
              full the room is.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {hospitality.fields.map((field, index) => {
              const pkg = watchedHospitality[index];
              const tier = watchedTiers.find((t) => t.id === pkg?.tierId);
              const covers = Number(pkg?.covers) || 0;
              const quote =
                tier && covers > 0
                  ? computeOrderFees([{ faceMinor: toMinor(Number(tier.price) || 0), qty: covers }])
                  : null;
              const depositPercent = Math.min(100, Math.max(1, Number(pkg?.depositPercent) || 100));

              return (
                <div key={field.id} className="space-y-3 rounded-lg border border-border p-4">
                  <div className="grid gap-3 sm:grid-cols-3">
                    <FormField
                      control={form.control}
                      name={`hospitality.${index}.name`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormLabel>Package name</FormLabel>
                          <FormControl>
                            <Input placeholder="Champagne table" {...f} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`hospitality.${index}.tierId`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormLabel>Priced from</FormLabel>
                          <Select onValueChange={f.onChange} value={f.value}>
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="Choose a ticket type" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              {watchedTiers.map((t) => (
                                <SelectItem key={t.id} value={t.id}>
                                  {t.name || 'Unnamed tier'} — {currency} {Number(t.price) || 0}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`hospitality.${index}.covers`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormLabel>Seats at the table</FormLabel>
                          <FormControl>
                            <Input type="number" min={1} max={60} {...f} />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  </div>

                  <FormField
                    control={form.control}
                    name={`hospitality.${index}.inclusions`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>What is included</FormLabel>
                        <FormControl>
                          <Textarea
                            rows={3}
                            placeholder={'Champagne on arrival\nThree-course dinner\nPrivate host'}
                            {...f}
                          />
                        </FormControl>
                        <FormDescription className="text-xs">
                          One per line. These appear on the event page exactly as written.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />

                  <div className="grid gap-3 sm:grid-cols-3">
                    <FormField
                      control={form.control}
                      name={`hospitality.${index}.depositPercent`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormLabel>Payable up front</FormLabel>
                          <FormControl>
                            <Input type="number" min={1} max={100} {...f} />
                          </FormControl>
                          <FormDescription className="text-xs">
                            {depositPercent >= 100
                              ? 'Paid in full at booking. Nothing to chase.'
                              : `${depositPercent}% deposit, the rest by the date below.`}
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`hospitality.${index}.balanceDueDate`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormLabel>Balance due by</FormLabel>
                          <FormControl>
                            <Input type="date" disabled={depositPercent >= 100} {...f} />
                          </FormControl>
                          <FormDescription className="text-xs">
                            The table is held until this date. If the balance never arrives it
                            goes back on sale.
                          </FormDescription>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                    <FormField
                      control={form.control}
                      name={`hospitality.${index}.zoneId`}
                      render={({ field: f }) => (
                        <FormItem>
                          <FormLabel>Door</FormLabel>
                          {/* `none` is the placeholder value the select needs; it must not
                              reach the event as a zone id that no door matches. */}
                          <Select
                            onValueChange={(v) => f.onChange(v === 'none' ? '' : v)}
                            value={f.value || 'none'}
                          >
                            <FormControl>
                              <SelectTrigger>
                                <SelectValue placeholder="No specific zone" />
                              </SelectTrigger>
                            </FormControl>
                            <SelectContent>
                              <SelectItem value="none">No specific zone</SelectItem>
                              {watchedZones.map((z) => (
                                <SelectItem key={z.id} value={z.id}>
                                  {z.name || 'Unnamed zone'}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </FormItem>
                      )}
                    />
                  </div>

                  {/*
                    The buyer's number, not the face value — a table quoted at face value on
                    this screen and charged all-in at checkout is how an organiser ends up
                    telling a customer the wrong price on the phone.
                  */}
                  {quote && (
                    <p className="text-sm text-muted-foreground">
                      A buyer pays{' '}
                      <span className="font-semibold text-foreground">
                        {currency} {toMajor(quote.buyerTotalMinor).toFixed(2)}
                      </span>{' '}
                      for this table — {covers} × {currency} {Number(tier?.price ?? 0).toFixed(2)}{' '}
                      including the service fee. You receive{' '}
                      <span className="font-semibold text-foreground">
                        {currency} {toMajor(quote.organiserPayoutMinor).toFixed(2)}
                      </span>
                      {depositPercent < 100 && (
                        <>
                          , with {currency}{' '}
                          {toMajor(
                            Math.round((quote.buyerTotalMinor * depositPercent) / 100)
                          ).toFixed(2)}{' '}
                          taken as the deposit
                        </>
                      )}
                      . Tickets are issued when the balance is settled, never on the deposit.
                    </p>
                  )}

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => hospitality.remove(index)}
                  >
                    <Trash2 className="h-4 w-4" /> Remove package
                  </Button>
                </div>
              );
            })}

            <Button
              type="button"
              variant="outline"
              disabled={watchedTiers.length === 0}
              onClick={() =>
                hospitality.append({
                  id: `table-${hospitality.fields.length + 1}-${Date.now()}`,
                  name: '',
                  tierId: watchedTiers[0]?.id ?? '',
                  covers: 8,
                  inclusions: '',
                  depositPercent: 100,
                  balanceDueDate: '',
                  zoneId: '',
                })
              }
            >
              <PlusCircle className="h-4 w-4" /> Add hospitality package
            </Button>
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Fundraising</CardTitle>
            <CardDescription>
              Let buyers add a donation alongside their ticket. We take no fee on donations.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField
              control={form.control}
              name="givingEnabled"
              render={({ field }) => (
                <FormItem className="flex items-center justify-between rounded-lg border border-border p-3">
                  <div className="space-y-0.5 pr-4">
                    <FormLabel>Ask for donations</FormLabel>
                    <FormDescription className="text-xs">
                      A donation is a separate amount from the ticket price and carries no
                      platform fee. It is also the only part Gift Aid can be claimed on — a
                      ticket is a payment for admission, and claiming on one costs a charity
                      the whole claim back.
                    </FormDescription>
                  </div>
                  <FormControl>
                    <Switch checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                </FormItem>
              )}
            />

            {form.watch('givingEnabled') && (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="givingAppeal"
                  render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>What the money does</FormLabel>
                      <FormControl>
                        <Input placeholder="£25 buys a week of hot meals" {...field} />
                      </FormControl>
                      <FormDescription className="text-xs">
                        One line, shown beside the ask. Concrete beats grateful.
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="givingSuggested"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Suggested amounts</FormLabel>
                      <FormControl>
                        <Input placeholder="5, 10, 25" {...field} />
                      </FormControl>
                      <FormDescription className="text-xs">
                        Up to four. The donor can always type their own.
                      </FormDescription>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="givingCharityNumber"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Registered charity number</FormLabel>
                      <FormControl>
                        <Input placeholder="1234567" {...field} />
                      </FormControl>
                      <FormDescription className="text-xs">
                        Shown to donors. Leave blank if you are not a registered charity —
                        you can still take donations, but not claim Gift Aid on them.
                      </FormDescription>
                    </FormItem>
                  )}
                />
              </div>
            )}
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Seating map</CardTitle>
            <CardDescription>
              Define colour-coded sections with lettered rows. Seats are labelled automatically
              (A1…A20, B1…B20) and the preview updates as you type.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {seating.fields.map((field, index) => (
              <div key={field.id} className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-6">
                <FormField
                  control={form.control}
                  name={`seating.${index}.name`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Section</FormLabel>
                      <FormControl>
                        <Input placeholder="VIP Stalls" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.color`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Colour</FormLabel>
                      <FormControl>
                        <Input type="color" className="h-10 p-1" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.price`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Price</FormLabel>
                      <FormControl>
                        <Input type="number" min={0} step="0.01" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.startRow`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Start row</FormLabel>
                      <FormControl>
                        <Input maxLength={1} placeholder="A" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.rows`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Rows</FormLabel>
                      <FormControl>
                        <Input type="number" min={1} max={26} {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.seatsPerRow`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Seats per row</FormLabel>
                      <FormControl>
                        <Input type="number" min={1} max={60} {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.tierId`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Sells from</FormLabel>
                      <Select
                        onValueChange={(v) => f.onChange(v === 'none' ? '' : v)}
                        value={f.value || 'none'}
                      >
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="none">Display only</SelectItem>
                          {watchedTiers.map((t) => (
                            <SelectItem key={t.id} value={t.id}>
                              {t.name || 'Unnamed tier'}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {f.value ? (
                        <FormDescription className="text-xs">
                          Buyers pick their own seats from this section, held while they pay.
                        </FormDescription>
                      ) : (
                        <p className="text-xs font-medium text-amber-600 dark:text-amber-500">
                          Display only — buyers can SEE these seats but cannot choose them.
                          Pick a ticket type to make them bookable.
                        </p>
                      )}
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.unavailableSeats`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Not for sale</FormLabel>
                      <FormControl>
                        <Input placeholder="A1, A2, F14" {...f} />
                      </FormControl>
                      <FormDescription className="text-xs">
                        Restricted view, a pillar, the camera position.
                      </FormDescription>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.accessibleSeats`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Held for access</FormLabel>
                      <FormControl>
                        <Input placeholder="B1, B2" {...f} />
                      </FormControl>
                      <FormDescription className="text-xs">
                        Wheelchair spaces and companion seats. Shown on the map as held back
                        and booked with you directly, never sold out from under someone who
                        needs them.
                      </FormDescription>
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name={`seating.${index}.preventOrphans`}
                  render={({ field: f }) => (
                    <FormItem className="flex items-center gap-3 space-y-0 sm:col-span-4">
                      <FormControl>
                        <Checkbox checked={f.value ?? false} onCheckedChange={f.onChange} />
                      </FormControl>
                      <Label className="cursor-pointer text-sm">
                        Prevent stranded single seats — refuse a selection that would leave one
                        empty seat on its own. Singles that already exist are never blamed on a
                        new buyer.
                      </Label>
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`seating.${index}.shape`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>Row layout</FormLabel>
                      <Select value={f.value ?? 'straight'} onValueChange={f.onChange}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="straight">Straight rows</SelectItem>
                          <SelectItem value="curve">Gently curved</SelectItem>
                          <SelectItem value="arc">Theatre arc</SelectItem>
                          <SelectItem value="angled">Angled block</SelectItem>
                          <SelectItem value="vertical">Vertical (side balcony, coach)</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormDescription className="text-xs">
                        Drawing only — seat F12 stays F12 whatever the shape, so changing this
                        never touches anything already sold.
                      </FormDescription>
                    </FormItem>
                  )}
                />
                {['curve', 'arc'].includes(watchedSeating?.[index]?.shape ?? '') && (
                  <FormField
                    control={form.control}
                    name={`seating.${index}.curveDegrees`}
                    render={({ field: f }) => (
                      <FormItem className="sm:col-span-2">
                        <FormLabel>Sweep (degrees)</FormLabel>
                        <FormControl>
                          <Input
                            type="number"
                            min={10}
                            max={180}
                            placeholder={
                              watchedSeating?.[index]?.shape === 'arc' ? '90' : '40'
                            }
                            {...f}
                            value={f.value ?? ''}
                          />
                        </FormControl>
                        <FormDescription className="text-xs">
                          How far the arc wraps. 40° is a gentle bow; 180° is a half circle.
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                )}
                <FormField
                  control={form.control}
                  name={`seating.${index}.rowSpec`}
                  render={({ field: f }) => (
                    <FormItem className="sm:col-span-4">
                      <FormLabel>Room shape</FormLabel>
                      <SeatMapBuilder
                        section={{
                          name: watchedSeating?.[index]?.name ?? '',
                          color: watchedSeating?.[index]?.color ?? '#b8860b',
                          startRow: watchedSeating?.[index]?.startRow ?? 'A',
                          rows: Number(watchedSeating?.[index]?.rows) || 1,
                          seatsPerRow: Number(watchedSeating?.[index]?.seatsPerRow) || 1,
                        }}
                        value={f.value}
                        onChange={f.onChange}
                        onShapeChange={(shape, curveDegrees) => {
                          form.setValue(`seating.${index}.shape`, shape, { shouldDirty: true });
                          if (curveDegrees) {
                            form.setValue(`seating.${index}.curveDegrees`, curveDegrees, {
                              shouldDirty: true,
                            });
                          }
                        }}
                      />
                    </FormItem>
                  )}
                />

                {/* Optional floor-plan canvas: drag individual seats where they sit. The row
                    builder above decides what seats exist; this decides where they go. */}
                <details className="group sm:col-span-4">
                  <summary className="cursor-pointer text-sm font-medium text-primary">
                    Arrange seats on a floor plan (optional)
                  </summary>
                  <div className="mt-3">
                    <SeatMapCanvas
                      section={{
                        id: watchedSeating?.[index]?.id ?? `section-${index}`,
                        name: watchedSeating?.[index]?.name ?? '',
                        color: watchedSeating?.[index]?.color ?? '#b8860b',
                        price: Number(watchedSeating?.[index]?.price) || 0,
                        startRow: watchedSeating?.[index]?.startRow ?? 'A',
                        rows: Number(watchedSeating?.[index]?.rows) || 1,
                        seatsPerRow: Number(watchedSeating?.[index]?.seatsPerRow) || 1,
                        shape: watchedSeating?.[index]?.shape,
                        curveDegrees: watchedSeating?.[index]?.curveDegrees,
                        rowSpec: watchedSeating?.[index]?.rowSpec,
                        seatCoords: watchedSeating?.[index]?.seatCoords,
                      }}
                      onChange={(coords) =>
                        form.setValue(`seating.${index}.seatCoords`, coords, { shouldDirty: true })
                      }
                    />
                  </div>
                </details>

                <div className="flex items-end sm:col-span-4">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => seating.remove(index)}
                  >
                    <Trash2 className="h-4 w-4" /> Remove section
                  </Button>
                </div>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() =>
                seating.append({
                  id: `section-${seating.fields.length + 1}-${Date.now()}`,
                  name: '',
                  color: SECTION_COLORS[seating.fields.length % SECTION_COLORS.length],
                  price: 0,
                  startRow: String.fromCharCode(65 + seating.fields.length),
                  rows: 5,
                  seatsPerRow: 20,
                  // Bookable by default — a map nobody can choose from is a picture,
                  // and "you can't choose seat to book" was a live-testing bug report,
                  // not a configuration. Display only remains available in the select.
                  tierId: watchedTiers[0]?.id ?? '',
                  unavailableSeats: '',
                  accessibleSeats: '',
                })
              }
            >
              <PlusCircle className="h-4 w-4" /> Add seating section
            </Button>

            {watchedSeating.length > 0 && (
              <>
                <Separator />
                {/* The form holds the seat lists as text a human types; the preview wants
                    the real shape. Converted here rather than storing two conventions. */}
                <SeatMapPreview
                  sections={watchedSeating.map((section) => ({
                    ...section,
                    unavailableSeats: parseSeatList(section.unavailableSeats),
                    accessibleSeats: parseSeatList(section.accessibleSeats),
                  }))}
                  currency={currency}
                  tiers={watchedTiers.map((tier) => ({
                    id: tier.id,
                    name: tier.name,
                    quantity: Number(tier.quantity) || 0,
                  }))}
                />
              </>
            )}
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Agenda &amp; sessions</CardTitle>
            <CardDescription>
              Talks, workshops and breakouts inside this event. Give a session a capacity and
              ticket holders reserve a place in it; leave it blank and it simply appears on the
              agenda. A place is booked against a ticket, so nobody buys a second ticket to
              attend a workshop they already paid for.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {sessions.fields.map((field, index) => (
              <div key={field.id} className="space-y-3 rounded-lg border border-border p-4">
                <div className="grid gap-3 sm:grid-cols-4">
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.title`}
                    render={({ field: f }) => (
                      <FormItem className="sm:col-span-2">
                        <FormLabel>Session</FormLabel>
                        <FormControl>
                          <Input placeholder="Building agentic systems" {...f} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.start`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Starts</FormLabel>
                        <FormControl>
                          <Input type="datetime-local" {...f} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.end`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Ends</FormLabel>
                        <FormControl>
                          <Input type="datetime-local" {...f} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div className="grid gap-3 sm:grid-cols-4">
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.track`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Track</FormLabel>
                        <FormControl>
                          <Input placeholder="Engineering" {...f} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.location`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Room</FormLabel>
                        <FormControl>
                          <Input placeholder="Workshop 2" {...f} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.speakerNames`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Speakers</FormLabel>
                        <FormControl>
                          <Input placeholder="Comma separated" {...f} />
                        </FormControl>
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`sessions.${index}.capacity`}
                    render={({ field: f }) => (
                      <FormItem>
                        <FormLabel>Places</FormLabel>
                        <FormControl>
                          <Input type="number" min={1} placeholder="No limit" {...f} />
                        </FormControl>
                        <FormDescription className="text-xs">
                          Blank for a keynote nobody needs to book.
                        </FormDescription>
                      </FormItem>
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name={`sessions.${index}.description`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Description (optional)</FormLabel>
                      <FormControl>
                        <Textarea rows={2} {...f} />
                      </FormControl>
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name={`sessions.${index}.allowedTierIds`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Included with</FormLabel>
                      <div className="flex flex-wrap gap-2">
                        {watchedTiers.map((tier) => {
                          const checked = f.value.includes(tier.id);
                          return (
                            <button
                              key={tier.id}
                              type="button"
                              onClick={() =>
                                f.onChange(
                                  checked
                                    ? f.value.filter((id: string) => id !== tier.id)
                                    : [...f.value, tier.id]
                                )
                              }
                              className={cn(
                                'rounded-full border px-3 py-1 text-xs transition-colors',
                                checked
                                  ? 'border-primary bg-primary/10 text-primary'
                                  : 'border-border text-muted-foreground hover:border-primary/40'
                              )}
                            >
                              {tier.name || 'Unnamed tier'}
                            </button>
                          );
                        })}
                      </div>
                      <FormDescription className="text-xs">
                        {f.value.length === 0
                          ? 'None selected — every ticket type may attend.'
                          : `Only these ${f.value.length} may reserve a place.`}
                      </FormDescription>
                    </FormItem>
                  )}
                />

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => sessions.remove(index)}
                >
                  <Trash2 className="h-4 w-4" /> Remove session
                </Button>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() =>
                sessions.append({
                  id: `session-${sessions.fields.length + 1}-${Date.now()}`,
                  title: '',
                  description: '',
                  start: '',
                  end: '',
                  track: '',
                  location: '',
                  speakerNames: '',
                  capacity: '',
                  allowedTierIds: [],
                })
              }
            >
              <PlusCircle className="h-4 w-4" /> Add session
            </Button>
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Sponsors</CardTitle>
            <CardDescription>
              Logos on the event page. Give a sponsor a tracked link on the Partners screen and
              put its code here, and their reach becomes clicks and sales you can show them
              rather than a number you assert.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {sponsors.fields.map((field, index) => (
              <div key={field.id} className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-4">
                <FormField
                  control={form.control}
                  name={`sponsors.${index}.name`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Sponsor</FormLabel>
                      <FormControl>
                        <Input {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`sponsors.${index}.logoUrl`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Logo</FormLabel>
                      {/*
                        Uploaded, not pasted. A URL box asks the sponsor's logo to already
                        be hosted somewhere — the same demand the organiser branding step
                        made until it moved to file pickers, and the same person asked for
                        the same fix here. The picker uploads into the organiser's media
                        library, so a sponsor used on three events is one file, not three.
                      */}
                      <div className="flex flex-wrap items-center gap-3">
                        {f.value ? (
                          // Any host — the optimiser only accepts allowlisted ones.
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={f.value}
                            alt=""
                            className="h-12 w-12 rounded-md border border-border object-contain"
                          />
                        ) : null}
                        <MediaPicker
                          organiserId={profile.uid}
                          value={f.value}
                          onChange={(url) => f.onChange(url)}
                        />
                        {f.value ? (
                          <Button type="button" variant="ghost" size="sm" onClick={() => f.onChange('')}>
                            Remove
                          </Button>
                        ) : null}
                      </div>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`sponsors.${index}.url`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Their site (optional)</FormLabel>
                      <FormControl>
                        <Input placeholder="https://…" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`sponsors.${index}.code`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Tracked code (optional)</FormLabel>
                      <FormControl>
                        <Input placeholder="ACMESPONSOR" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="sm:col-span-4">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => sponsors.remove(index)}
                  >
                    <Trash2 className="h-4 w-4" /> Remove sponsor
                  </Button>
                </div>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() => sponsors.append({ name: '', logoUrl: '', url: '', code: '' })}
            >
              <PlusCircle className="h-4 w-4" /> Add sponsor
            </Button>
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Speakers &amp; scheduling</CardTitle>
            <CardDescription>Optional line-up and recurring series settings.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {speakers.fields.map((field, index) => (
              <div key={field.id} className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name={`speakers.${index}.name`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Name</FormLabel>
                      <FormControl>
                        <Input {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`speakers.${index}.title`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Title</FormLabel>
                      <FormControl>
                        <Input {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name={`speakers.${index}.photoUrl`}
                  render={({ field: f }) => (
                    <FormItem>
                      <FormLabel>Photo URL</FormLabel>
                      <FormControl>
                        <Input placeholder="https://" {...f} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="sm:col-span-3">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => speakers.remove(index)}
                  >
                    <Trash2 className="h-4 w-4" /> Remove speaker
                  </Button>
                </div>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() => speakers.append({ name: '', title: '', photoUrl: '' })}
            >
              <PlusCircle className="h-4 w-4" /> Add speaker
            </Button>

            <Separator />

            <FormField
              control={form.control}
              name="isRecurring"
              render={({ field }) => (
                <FormItem className="flex items-center gap-3 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                  <FormLabel className="cursor-pointer">This is a recurring event</FormLabel>
                </FormItem>
              )}
            />

            {isRecurring && (
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="recurrenceFrequency"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Frequency</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger>
                            <SelectValue placeholder="Weekly" />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="weekly">Weekly</SelectItem>
                          <SelectItem value="monthly">Monthly</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="recurrenceEndDate"
                  render={({ field }) => (
                    <FormItem className="flex flex-col">
                      <FormLabel>Series ends</FormLabel>
                      <Popover>
                        <PopoverTrigger asChild>
                          <FormControl>
                            <Button type="button" variant="outline" className="justify-start font-normal">
                              <CalendarIcon className="h-4 w-4" />
                              {field.value ? field.value.toDateString() : 'Select a date'}
                            </Button>
                          </FormControl>
                        </PopoverTrigger>
                        <PopoverContent className="p-0" align="start">
                          <Calendar
                            mode="single"
                            selected={field.value}
                            onSelect={field.onChange}
                            disabled={{ before: new Date() }}
                          />
                        </PopoverContent>
                      </Popover>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>
            )}
          </CardContent>
        </Card>

        {/* --------------------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle>Publish</CardTitle>
            <CardDescription>
              You control when this goes live. Featured placement is purchased separately from the
              promotions page.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <FormField
              control={form.control}
              name="publish"
              render={({ field }) => (
                <FormItem className="flex items-center gap-3 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                  <Label className="cursor-pointer">Publish immediately</Label>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="unlisted"
              render={({ field }) => (
                <FormItem className="flex items-center gap-3 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                  <Label className="cursor-pointer">
                    Private event — only people with the link can find it. It stays off the
                    homepage, browse, search and the sitemap; the link itself still sells
                    tickets normally.
                  </Label>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="autoUpgradeOnSellout"
              render={({ field }) => (
                <FormItem className="flex items-center gap-3 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                  <Label className="cursor-pointer">
                    If a ticket type sells out, move buyers up to the next one at the price
                    they chose — you give away the difference instead of refusing the sale.
                    Never uses hidden tiers, and never applies to chosen seats.
                  </Label>
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="featured"
              render={({ field }) => (
                <FormItem className="flex items-center gap-3 space-y-0">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                  </FormControl>
                  <Label className="cursor-pointer">
                    Request featured homepage placement — reviewed and billed before it
                    goes live; ticking this does not feature the event by itself
                  </Label>
                </FormItem>
              )}
            />
          </CardContent>
        </Card>

        {/*
          The SEO score — how this listing will perform in search, live as it is
          typed. Every check maps to a real ranking or rich-result requirement
          (shared/seo-score.ts), and each failing one says exactly what to change.
        */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center justify-between text-base">
              <span>SEO score</span>
              {(() => {
                const seo = scoreEventListing({
                  title: form.watch('title'),
                  description: form.watch('description'),
                  imageUrl: form.watch('imageUrl'),
                  category: form.watch('category'),
                  location: form.watch('location'),
                  hasCoordinates: Boolean(form.watch('lat') && form.watch('lng')),
                  date: form.watch('date')?.toISOString?.(),
                  hasTiers: (form.watch('ticketTiers') ?? []).length > 0,
                  listing: form.watch('unlisted') ? 'unlisted' : 'public',
                });
                return (
                  <span
                    className={
                      seo.score >= 70
                        ? 'text-success'
                        : seo.score >= 45
                          ? 'text-amber-500'
                          : 'text-destructive'
                    }
                  >
                    {seo.score}/100 — {seo.grade}
                  </span>
                );
              })()}
            </CardTitle>
            <CardDescription>
              How this listing performs in Google — the score rises as the gaps below are
              closed. A complete listing is eligible for the events carousel with price,
              date and venue shown directly in search results.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5">
            {scoreEventListing({
              title: form.watch('title'),
              description: form.watch('description'),
              imageUrl: form.watch('imageUrl'),
              category: form.watch('category'),
              location: form.watch('location'),
              hasCoordinates: Boolean(form.watch('lat') && form.watch('lng')),
              date: form.watch('date')?.toISOString?.(),
              hasTiers: (form.watch('ticketTiers') ?? []).length > 0,
              listing: form.watch('unlisted') ? 'unlisted' : 'public',
            }).checks.map((check) => (
              <div key={check.label} className="flex items-start gap-2 text-sm">
                {check.ok ? (
                  <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
                ) : (
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
                )}
                <span className={check.ok ? 'text-muted-foreground' : ''}>
                  <span className="font-medium">{check.label}</span>
                  {!check.ok && (
                    <span className="block text-xs text-muted-foreground">{check.advice}</span>
                  )}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>

        <div className="flex gap-3">
          <Button type="submit" variant="royal" size="lg" disabled={submitting}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {existingEvent ? 'Save changes' : 'Create event'}
          </Button>
          <Button type="button" variant="outline" size="lg" onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </form>
    </Form>
  );
}
