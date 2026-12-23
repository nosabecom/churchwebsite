// Shared by the prerendered calendar feed and the in-browser ".ics" buttons,
// so keep this file free of server-only and DOM-only APIs.

export interface IcsEvent {
    id: string;
    title: string;
    date: string;
    endDate?: string;
    startTime: string;
    endTime: string;
    allDay?: boolean;
    timeLabel?: string;
    location: string;
    description: string;
    category?: string;
}

const CHURCH_ADDRESS = "70-3904 Millar Avenue, Saskatoon, SK S7P 0B1";
const CHURCH_VENUES = ["main auditorium", "cornerstone assembly"];
const TIME_ZONE = "America/Regina";

const encoder = new TextEncoder();

/** True only for on-site venues, so off-site and TBA events never get the church address. */
export const isChurchVenue = (location: string): boolean => {
    const venue = location.trim().toLowerCase();
    return CHURCH_VENUES.includes(venue) || venue.includes("millar");
};

export const formatIcsLocation = (location: string): string =>
    isChurchVenue(location) && !location.toLowerCase().includes("millar")
        ? `${location}, ${CHURCH_ADDRESS}`
        : location;

export const isTimeUnconfirmed = (event: Pick<IcsEvent, "timeLabel" | "allDay">): boolean =>
    event.allDay === true || /\bTBA\b/i.test(event.timeLabel ?? "");

const isAllDay = (event: IcsEvent) =>
    Boolean(event.endDate && event.endDate !== event.date) || isTimeUnconfirmed(event);

/** `data-ics-*` attributes read back by the calendar buttons in layout.astro. */
export const icsDataAttributes = (event: IcsEvent) => ({
    "data-ics-id": event.id,
    "data-ics-title": event.title,
    "data-ics-date": event.date,
    "data-ics-end-date": event.endDate,
    "data-ics-start": event.startTime,
    "data-ics-end": event.endTime,
    "data-ics-all-day": String(isAllDay(event)),
    "data-ics-time-label": event.timeLabel,
    "data-ics-location": formatIcsLocation(event.location),
    "data-ics-desc": event.description,
    "data-ics-category": event.category,
});

export const formatDtstamp = (date: Date): string =>
    date.toISOString().replace(/\.\d{3}/, "").replace(/[-:]/g, "");

const escapeText = (value: string) =>
    value
        .replace(/\\/g, "\\\\")
        .replace(/\r?\n/g, "\\n")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,");

/** RFC 5545 line folding: 75 octets per line, counting the leading space on continuations. */
const foldLine = (line: string) => {
    const chunks: string[] = [];
    let current = "";
    let currentBytes = 0;
    for (const character of line) {
        const characterBytes = encoder.encode(character).length;
        const limit = chunks.length === 0 ? 75 : 74;
        if (currentBytes + characterBytes > limit) {
            chunks.push(current);
            current = "";
            currentBytes = 0;
        }
        current += character;
        currentBytes += characterBytes;
    }
    chunks.push(current);
    return chunks.join("\r\n ");
};

const dateStamp = (date: string, addDays = 0) => {
    const [year, month, day] = date.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day + addDays))
        .toISOString()
        .slice(0, 10)
        .replaceAll("-", "");
};

const timeStamp = (time: string) => `${time.replace(":", "")}00`;

const buildEventLines = (event: IcsEvent, dtstamp: string): string[] => {
    const lines = [
        "BEGIN:VEVENT",
        `UID:${event.id}@rccgcornerstonesk.ca`,
        `DTSTAMP:${dtstamp}`,
    ];

    if (isAllDay(event)) {
        // DTEND is exclusive for all-day events, so it lands one day after the last day.
        lines.push(
            `DTSTART;VALUE=DATE:${dateStamp(event.date)}`,
            `DTEND;VALUE=DATE:${dateStamp(event.endDate ?? event.date, 1)}`,
        );
    } else {
        const endsNextDay = event.endTime <= event.startTime;
        lines.push(
            `DTSTART;TZID=${TIME_ZONE}:${dateStamp(event.date)}T${timeStamp(event.startTime)}`,
            `DTEND;TZID=${TIME_ZONE}:${dateStamp(event.date, endsNextDay ? 1 : 0)}T${timeStamp(event.endTime)}`,
        );
    }

    const description = event.timeLabel
        ? `${event.description} (${event.timeLabel})`
        : event.description;

    lines.push(
        `SUMMARY:${escapeText(`${event.title} — RCCG Cornerstone Assembly`)}`,
        `LOCATION:${escapeText(formatIcsLocation(event.location))}`,
        `DESCRIPTION:${escapeText(description)}`,
    );
    if (event.category) lines.push(`CATEGORIES:${escapeText(event.category)}`);
    lines.push("END:VEVENT");

    return lines;
};

const buildIcs = (events: readonly IcsEvent[], dtstamp: string, calendarProperties: string[] = []) => {
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//RCCG Cornerstone Assembly//Church Calendar//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        ...calendarProperties,
        "BEGIN:VTIMEZONE",
        `TZID:${TIME_ZONE}`,
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        "TZOFFSETFROM:-0600",
        "TZOFFSETTO:-0600",
        "TZNAME:CST",
        "END:STANDARD",
        "END:VTIMEZONE",
        ...events.flatMap((event) => buildEventLines(event, dtstamp)),
        "END:VCALENDAR",
    ];

    return `${lines.map(foldLine).join("\r\n")}\r\n`;
};

export const buildSingleEventIcs = (event: IcsEvent, dtstamp: string): string =>
    buildIcs([event], dtstamp);

export const buildCalendarIcs = (events: readonly IcsEvent[], dtstamp: string): string =>
    buildIcs(events, dtstamp, [
        "X-WR-CALNAME:RCCG Cornerstone Assembly",
        `X-WR-TIMEZONE:${TIME_ZONE}`,
        `X-WR-CALDESC:${escapeText("Upcoming services, Bible study, Power Night, and church gatherings at RCCG Cornerstone Assembly in Saskatoon.")}`,
    ]);
