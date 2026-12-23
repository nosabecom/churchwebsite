import type { APIRoute } from "astro";
import { churchEvents } from "../data/events";
import { buildCalendarIcs, formatDtstamp } from "../lib/ics";

export const prerender = true;

export const GET: APIRoute = () =>
    new Response(buildCalendarIcs(churchEvents, formatDtstamp(new Date())), {
        status: 200,
        headers: {
            "Content-Type": "text/calendar; charset=utf-8",
            "Content-Disposition": 'inline; filename="cornerstone-assembly-events.ics"',
        },
    });
