import type { APIRoute } from "astro";
import { churchEvents, type ChurchEvent } from "../data/events";

export const prerender = true;

const CHURCH_ADDRESS = "70-3904 Millar Avenue, Saskatoon, SK S7P 0B1";

const pad2 = (n: number) => String(n).padStart(2, "0");

const escapeIcs = (value: string) =>
    value
        .replace(/\\/g, "\\\\")
        .replace(/\r?\n/g, "\\n")
        .replace(/;/g, "\\;")
        .replace(/,/g, "\\,");

const foldLine = (line: string) => {
    const chunks: string[] = [];
    let current = "";
    let currentBytes = 0;
    for (const ch of line) {
        const chBytes = new TextEncoder().encode(ch).length;
        const limit = chunks.length === 0 ? 75 : 74;
        if (currentBytes + chBytes > limit && current.length > 0) {
            chunks.push(current);
            current = ch;
            currentBytes = chBytes;
        } else {
            current += ch;
            currentBytes += chBytes;
        }
    }
    if (current.length > 0) chunks.push(current);
    return chunks.join("\r\n ");
};

const addUtcDays = (dateStr: string, days: number) => {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    return `${dt.getUTCFullYear()}${pad2(dt.getUTCMonth() + 1)}${pad2(dt.getUTCDate())}`;
};

const formatLocalStamp = (dateStr: string, timeStr: string) => {
    const [y, m, d] = dateStr.split("-").map(Number);
    const [hh, mm] = timeStr.split(":").map(Number);
    return `${y}${pad2(m)}${pad2(d)}T${pad2(hh)}${pad2(mm)}00`;
};

const formatLocation = (location: string) => {
    const lower = location.toLowerCase();
    if (
        lower.includes("toronto") ||
        lower.includes("online") ||
        lower.includes("zoom") ||
        lower.includes("saskatoon") ||
        lower.includes("millar")
    ) {
        return location;
    }
    return `${location}, ${CHURCH_ADDRESS}`;
};

const buildEventLines = (event: ChurchEvent, dtstamp: string): string[] => {
    const lines: string[] = [
        "BEGIN:VEVENT",
        `UID:${event.id}@rccgcornerstonesk.ca`,
        `DTSTAMP:${dtstamp}`,
    ];

    if (event.endDate && event.endDate !== event.date) {
        lines.push(`DTSTART;VALUE=DATE:${event.date.replaceAll("-", "")}`);
        lines.push(`DTEND;VALUE=DATE:${addUtcDays(event.endDate, 1)}`);
    } else {
        const startStamp = formatLocalStamp(event.date, event.startTime);
        const [startH, startM] = event.startTime.split(":").map(Number);
        const [endH, endM] = event.endTime.split(":").map(Number);
        const wrapsNextDay = endH * 60 + endM <= startH * 60 + startM;
        const endDateKey = wrapsNextDay
            ? (() => {
                  const [y, m, d] = event.date.split("-").map(Number);
                  const next = new Date(Date.UTC(y, m - 1, d + 1));
                  return `${next.getUTCFullYear()}-${pad2(next.getUTCMonth() + 1)}-${pad2(next.getUTCDate())}`;
              })()
            : event.date;
        const endStamp = formatLocalStamp(endDateKey, event.endTime);

        lines.push(`DTSTART;TZID=America/Regina:${startStamp}`);
        lines.push(`DTEND;TZID=America/Regina:${endStamp}`);
    }

    const description = event.timeLabel
        ? `${event.description} (${event.timeLabel})`
        : event.description;

    lines.push(`SUMMARY:${escapeIcs(`${event.title} — RCCG Cornerstone Assembly`)}`);
    lines.push(`LOCATION:${escapeIcs(formatLocation(event.location))}`);
    lines.push(`DESCRIPTION:${escapeIcs(description)}`);
    lines.push(`CATEGORIES:${escapeIcs(event.category)}`);
    lines.push("END:VEVENT");

    return lines;
};

export const GET: APIRoute = () => {
    const now = new Date();
    const dtstamp = `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}Z`;

    const lines: string[] = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//RCCG Cornerstone Assembly//Church Calendar//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:RCCG Cornerstone Assembly",
        "X-WR-TIMEZONE:America/Regina",
        "X-WR-CALDESC:Upcoming services, Bible study, Power Night, and church gatherings at RCCG Cornerstone Assembly in Saskatoon.",
        "BEGIN:VTIMEZONE",
        "TZID:America/Regina",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        "TZOFFSETFROM:-0600",
        "TZOFFSETTO:-0600",
        "TZNAME:CST",
        "END:STANDARD",
        "END:VTIMEZONE",
        ...churchEvents.flatMap((item) => buildEventLines(item, dtstamp)),
        "END:VCALENDAR",
    ];

    const body = `${lines.map(foldLine).join("\r\n")}\r\n`;

    return new Response(body, {
        status: 200,
        headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Content-Disposition": 'inline; filename="cornerstone-assembly-events.ics"',
        },
    });
};
