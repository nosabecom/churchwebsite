export type EventCategory = "Worship" | "Program" | "Community";

export interface ChurchEvent {
    id: string;
    date: string;
    endDate?: string;
    dateRangeLabel?: string;
    startTime: string;
    endTime: string;
    allDay?: boolean;
    timeLabel?: string;
    title: string;
    location: string;
    description: string;
    category: EventCategory;
    featured?: boolean;
}

export interface AnnualProgramMonth {
    monthKey: string;
    label: string;
    theme?: string;
    items: Array<{
        title: string;
        when: string;
        eventId?: string;
        category: EventCategory;
    }>;
}

const CALENDAR_TIME_ZONE = "America/Regina";
const MIN_MONTHS_TO_PUBLISH = 6;
const PROGRAM_YEAR_END = { year: 2027, monthIndex: 11 }; // December 2027

const dateKey = (date: Date) => [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
].join("-");

const dateFromKey = (value: string) => new Date(`${value}T12:00:00Z`);

const reginaToday = () => {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: CALENDAR_TIME_ZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
    }).formatToParts(new Date());

    const part = (type: Intl.DateTimeFormatPartTypes) =>
        Number(parts.find((item) => item.type === type)?.value);

    return new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
};

const addMonths = (date: Date, amount: number) =>
    new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + amount, 1));

const event = (
    date: Date,
    values: Omit<ChurchEvent, "id" | "date"> & { slug: string },
): ChurchEvent => ({
    id: `${dateKey(date)}-${values.slug}`,
    date: dateKey(date),
    endDate: values.endDate,
    dateRangeLabel: values.dateRangeLabel,
    startTime: values.startTime,
    endTime: values.endTime,
    timeLabel: values.timeLabel,
    title: values.title,
    location: values.location,
    description: values.description,
    category: values.category,
    featured: values.featured,
});

const specialPrograms2027: ChurchEvent[] = [
    // January 2027
    {
        id: "2027-01-01-annual-thanksgiving",
        date: "2027-01-01",
        endDate: "2027-01-03",
        dateRangeLabel: "Jan 1–3, 2027",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "Jan 1–3 · Schedule TBA",
        title: "Annual Thanksgiving",
        location: "Main Auditorium",
        description: "Beginning 2027 together in gratitude, joyful praise, and thanksgiving as a church family.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-01-07-act2-prayer-retreat",
        date: "2027-01-07",
        endDate: "2027-01-09",
        dateRangeLabel: "Jan 7–9, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Jan 7–9 · Toronto",
        title: "ACT2 / Prayer Retreat",
        location: "Toronto",
        description: "Three days of focused prayer, renewal, and seeking God for the new year.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-01-24-panel-discussion",
        date: "2027-01-24",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM · During Sunday Service",
        title: "Panel Discussion",
        location: "Main Auditorium",
        description: "An interactive Sunday panel conversation engaging real-life faith questions together.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-01-31-total-man-tax-info",
        date: "2027-01-31",
        startTime: "12:00",
        endTime: "13:30",
        timeLabel: "Sunday · Time TBA",
        title: "Total Man: Tax Info",
        location: "Main Auditorium",
        description: "Practical tax and financial stewardship session hosted by Cornerstone's Total Man ministry.",
        category: "Community",
        featured: true,
    },

    // February 2027 — Family Life and Relationship (Theme: The Good Wine — John 2:10)
    ...(["2027-02-07", "2027-02-14", "2027-02-21", "2027-02-28"] as const).map((date, idx) => ({
        id: `${date}-family-life-the-good-wine`,
        date,
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM",
        title: "Family Life & Relationship: The Good Wine",
        location: "Main Auditorium",
        description: `Week ${idx + 1} of our February Family Life and Relationship series — Theme: The Good Wine (John 2:10).`,
        category: "Program" as EventCategory,
        featured: idx === 0,
    })),
    {
        id: "2027-02-26-family-deliverance-night",
        date: "2027-02-26",
        startTime: "19:00",
        endTime: "22:00",
        timeLabel: "Evening · Time TBA",
        title: "Family Deliverance Night",
        location: "Main Auditorium",
        description: "Special Friday night of prayer, healing, and restoration for families as part of Family Life Month (The Good Wine — John 2:10).",
        category: "Worship",
        featured: true,
    },

    // March 2027
    {
        id: "2027-03-14-solemn-assembly-1",
        date: "2027-03-14",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "Sunday · Time TBA",
        title: "Solemn Assembly 1",
        location: "Main Auditorium",
        description: "A dedicated Sunday of consecration, heartfelt worship, and seeking the Lord together.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-03-18-act2-wim",
        date: "2027-03-18",
        endDate: "2027-03-21",
        dateRangeLabel: "Mar 18–21, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Mar 18–21 · Schedule TBA",
        title: "ACT2 / WIM",
        location: "Details TBA",
        description: "ACT2 / Women in Ministry gathering.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-03-21-hymnal-service",
        date: "2027-03-21",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM",
        title: "Hymnal Service",
        location: "Main Auditorium",
        description: "A special Sunday lifting timeless hymns of faith together with the Cornerstone Choir.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-03-28-easter-sunday",
        date: "2027-03-28",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM",
        title: "Easter Sunday",
        location: "Main Auditorium",
        description: "Celebrating the resurrection of Jesus Christ with joyful worship, Scripture, and family.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-03-29-communities-fellowship-hangout-easter",
        date: "2027-03-29",
        startTime: "18:00",
        endTime: "21:00",
        allDay: true,
        timeLabel: "Easter Monday Evening",
        title: "Communities Fellowship Hangout",
        location: "Saskatoon · Details TBA",
        description: "An evening of relaxed fellowship and connection across our Cornerstone communities on Easter Monday.",
        category: "Community",
        featured: true,
    },

    // April 2027
    {
        id: "2027-04-10-workers-retreat",
        date: "2027-04-10",
        startTime: "09:00",
        endTime: "15:00",
        timeLabel: "Saturday · Time TBA",
        title: "Worker's Retreat",
        location: "Main Auditorium",
        description: "Refueling, training, and praying together for all Cornerstone service units and leaders.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-04-16-young-adult-conf",
        date: "2027-04-16",
        endDate: "2027-04-19",
        dateRangeLabel: "Apr 16–19, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Apr 16–19 · Schedule TBA",
        title: "Young Adult Conference",
        location: "Details TBA",
        description: "Four days of worship, conversations, and purpose-driven discipleship for young adults.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-04-25-total-man",
        date: "2027-04-25",
        startTime: "12:00",
        endTime: "13:30",
        timeLabel: "Sunday · Time TBA",
        title: "Total Man",
        location: "Main Auditorium",
        description: "Total Man gathering equipping men in faith, leadership, and brotherhood.",
        category: "Community",
    },

    // May 2027
    {
        id: "2027-05-08-woman-excel-27",
        date: "2027-05-08",
        endDate: "2027-05-09",
        dateRangeLabel: "May 8–9, 2027",
        startTime: "09:00",
        endTime: "16:00",
        timeLabel: "May 8 & 9 · Schedule TBA",
        title: "WE'27 (Woman Excel 2027)",
        location: "Main Auditorium",
        description: "Our annual Woman Excel conference empowering women across Saskatoon to thrive in faith and purpose.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-05-14-act2-r2-aps",
        date: "2027-05-14",
        endDate: "2027-05-16",
        dateRangeLabel: "May 14–16, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "May 14–16 · Schedule TBA",
        title: "ACT2 / R2 / APS",
        location: "Details TBA",
        description: "ACT2 / Region 2 / Annual Pastors & Leaders Summit.",
        category: "Program",
    },
    {
        id: "2027-05-30-total-man",
        date: "2027-05-30",
        startTime: "12:00",
        endTime: "13:30",
        timeLabel: "Sunday · Time TBA",
        title: "Total Man",
        location: "Main Auditorium",
        description: "Total Man gathering equipping men in faith, leadership, and brotherhood.",
        category: "Community",
    },

    // June 2027
    {
        id: "2027-06-07-joint-ministers-bod",
        date: "2027-06-07",
        startTime: "20:00",
        endTime: "21:30",
        timeLabel: "8:00 PM",
        title: "Joint Ministers & BOD Meeting",
        location: "Cornerstone Assembly",
        description: "Semi-annual joint meeting for ministers and Board of Directors (first Monday in June).",
        category: "Program",
    },
    {
        id: "2027-06-09-act2-convention",
        date: "2027-06-09",
        endDate: "2027-06-12",
        dateRangeLabel: "Jun 9–12, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Jun 9–12 · Schedule TBA",
        title: "ACT2 Convention",
        location: "Details TBA",
        description: "Annual ACT2 Convention gathering churches together in worship and the word.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-06-24-cac-2027",
        date: "2027-06-24",
        endDate: "2027-06-27",
        dateRangeLabel: "Jun 24–27, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Jun 24–27 · Schedule TBA",
        title: "CAC 2027",
        location: "Main Auditorium",
        description: "Cornerstone Assembly Convention 2027 — four days of revival, teaching, and celebration in Saskatoon.",
        category: "Program",
        featured: true,
    },

    // July 2027
    {
        id: "2027-07-01-ca-bbq",
        date: "2027-07-01",
        startTime: "12:00",
        endTime: "17:00",
        timeLabel: "Canada Day · Time TBA",
        title: "CA BBQ",
        location: "Saskatoon · Venue TBA",
        description: "Annual Cornerstone Assembly Canada Day BBQ — bring family and friends for food, games, and fellowship.",
        category: "Community",
        featured: true,
    },
    {
        id: "2027-07-11-agm",
        date: "2027-07-11",
        startTime: "11:30",
        endTime: "13:00",
        timeLabel: "Sunday · Time TBA",
        title: "Annual General Meeting (AGM)",
        location: "Main Auditorium",
        description: "Cornerstone Assembly Annual General Meeting reviewing our mission, stewardship, and plans ahead.",
        category: "Community",
        featured: true,
    },
    {
        id: "2027-07-11-panel-discussion",
        date: "2027-07-11",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM · During Sunday Service",
        title: "Panel Discussion",
        location: "Main Auditorium",
        description: "Sunday panel discussion exploring Scripture and practical Christian living.",
        category: "Program",
    },
    {
        id: "2027-07-16-p2-mens-conference",
        date: "2027-07-16",
        endDate: "2027-07-17",
        dateRangeLabel: "Jul 16–17, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Jul 16–17 · Schedule TBA",
        title: "P2 / Men's Conference",
        location: "Details TBA",
        description: "Province 2 Men's Conference.",
        category: "Program",
    },
    {
        id: "2027-07-25-total-man",
        date: "2027-07-25",
        startTime: "12:00",
        endTime: "13:30",
        timeLabel: "Sunday · Time TBA",
        title: "Total Man",
        location: "Main Auditorium",
        description: "Total Man gathering equipping men in faith, leadership, and brotherhood.",
        category: "Community",
    },

    // August 2027
    {
        id: "2027-08-14-kingdom-heritage",
        date: "2027-08-14",
        endDate: "2027-08-15",
        dateRangeLabel: "Aug 14–15, 2027",
        startTime: "09:00",
        endTime: "15:00",
        timeLabel: "Aug 14 & 15 · Schedule TBA",
        title: "Kingdom Heritage",
        location: "Main Auditorium",
        description: "Two joyful days of Bible discovery, worship, and faith-building activities for our children and next generation.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-08-27-prayer-retreat",
        date: "2027-08-27",
        endDate: "2027-08-29",
        dateRangeLabel: "Aug 27–29, 2027",
        startTime: "18:00",
        endTime: "21:00",
        timeLabel: "Aug 27–29 · Schedule TBA",
        title: "Prayer Retreat",
        location: "Main Auditorium",
        description: "Three days of focused prayer, intercession, and spiritual renewal closing out August together.",
        category: "Worship",
        featured: true,
    },

    // September 2027
    {
        id: "2027-09-04-young-adult-creation-of-purpose",
        date: "2027-09-04",
        startTime: "10:00",
        endTime: "15:00",
        timeLabel: "Saturday · Time TBA",
        title: "Young Adult: Creation of Purpose",
        location: "Main Auditorium",
        description: "A focused Saturday gathering helping young adults discover and walk in God-given purpose.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-09-10-regional-women-conf",
        date: "2027-09-10",
        endDate: "2027-09-12",
        dateRangeLabel: "Sep 10–12, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Sep 10–12 · Schedule TBA",
        title: "Regional Women Conference",
        location: "Details TBA",
        description: "Three days of worship, encouragement, and regional fellowship for women.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-09-19-hymnal-service",
        date: "2027-09-19",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM",
        title: "Hymnal Service",
        location: "Main Auditorium",
        description: "A special Sunday lifting classic hymns of worship together as one church family.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-09-24-movc-27",
        date: "2027-09-24",
        endDate: "2027-09-26",
        dateRangeLabel: "Sep 24–26, 2027",
        startTime: "09:00",
        endTime: "17:00",
        timeLabel: "Sep 24–26 · Schedule TBA",
        title: "MOVC'27 (Men of Valour Conference)",
        location: "Main Auditorium",
        description: "Men of Valour Conference 2027 — three days of spiritual renewal, worship, and purpose.",
        category: "Program",
        featured: true,
    },

    // October 2027
    {
        id: "2027-10-01-prayer-and-fasting-month",
        date: "2027-10-01",
        endDate: "2027-10-31",
        dateRangeLabel: "Oct 1–31, 2027",
        startTime: "06:00",
        endTime: "21:00",
        timeLabel: "All Month · Oct 1–31",
        title: "Annual CA Prayer & Fasting Month",
        location: "Churchwide",
        description: "Our annual month-long season of prayer, fasting, and seeking God together across Cornerstone Assembly.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-10-10-solemn-assembly-2",
        date: "2027-10-10",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "Sunday · Time TBA",
        title: "Solemn Assembly 2",
        location: "Main Auditorium",
        description: "Our autumn Solemn Assembly during Cornerstone's Annual Prayer and Fasting Month.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-10-22-sop-2027",
        date: "2027-10-22",
        startTime: "19:00",
        endTime: "22:00",
        timeLabel: "Friday Evening · Time TBA",
        title: "S.O.P. 2027",
        location: "Main Auditorium",
        description: "Sound of Praise 2027 — a night of unhurried worship and thanksgiving in Saskatoon.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-10-31-total-man",
        date: "2027-10-31",
        startTime: "12:00",
        endTime: "13:30",
        timeLabel: "Sunday · Time TBA",
        title: "Total Man",
        location: "Main Auditorium",
        description: "Total Man gathering equipping men in faith, leadership, and brotherhood.",
        category: "Community",
    },

    // November 2027
    {
        id: "2027-11-11-p2-youth-program",
        date: "2027-11-11",
        startTime: "10:00",
        endTime: "16:00",
        timeLabel: "Thursday · Time TBA",
        title: "P2 / Youth Program",
        location: "Details TBA",
        description: "Province 2 Youth Program.",
        category: "Program",
    },
    {
        id: "2027-11-13-workers-retreat",
        date: "2027-11-13",
        startTime: "09:00",
        endTime: "15:00",
        timeLabel: "Saturday · Time TBA",
        title: "Worker's Retreat",
        location: "Main Auditorium",
        description: "Our autumn retreat for all Cornerstone service units to pray, reflect, and prepare for the year ahead.",
        category: "Program",
        featured: true,
    },
    {
        id: "2027-11-21-grandparents-day",
        date: "2027-11-21",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "9:00 AM–12:00 PM",
        title: "Grandparents Day",
        location: "Main Auditorium",
        description: "Honoring and celebrating the wisdom, love, and legacy of our grandparents during Sunday worship.",
        category: "Community",
        featured: true,
    },
    {
        id: "2027-11-28-total-man",
        date: "2027-11-28",
        startTime: "12:00",
        endTime: "13:30",
        timeLabel: "Sunday · Time TBA",
        title: "Total Man",
        location: "Main Auditorium",
        description: "Total Man gathering equipping men in faith, leadership, and brotherhood.",
        category: "Community",
    },

    // December 2027
    {
        id: "2027-12-06-joint-ministers-bod",
        date: "2027-12-06",
        startTime: "20:00",
        endTime: "21:30",
        timeLabel: "8:00 PM",
        title: "Joint Ministers & BOD Meeting",
        location: "Cornerstone Assembly",
        description: "Semi-annual joint meeting for ministers and Board of Directors (first Monday in December).",
        category: "Program",
    },
    {
        id: "2027-12-19-christmas-carol",
        date: "2027-12-19",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "Sunday · Time TBA",
        title: "Christmas Carol",
        location: "Main Auditorium",
        description: "Celebrating the birth of Christ with Christmas carols, choir ministry, and joyful worship.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-12-26-annual-thanksgiving-week",
        date: "2027-12-26",
        endDate: "2028-01-02",
        dateRangeLabel: "Dec 26, 2027 – Jan 2, 2028",
        startTime: "09:00",
        endTime: "12:00",
        timeLabel: "Dec 26 – Jan 2 · Schedule TBA",
        title: "Annual Thanksgiving Week",
        location: "Main Auditorium",
        description: "A week of praise and gratitude thanking God for His faithfulness throughout 2027.",
        category: "Worship",
        featured: true,
    },
    {
        id: "2027-12-26-communities-fellowship-hangout-boxing-day",
        date: "2027-12-26",
        startTime: "18:00",
        endTime: "21:00",
        allDay: true,
        timeLabel: "Boxing Day Evening",
        title: "Communities Fellowship Hangout",
        location: "Saskatoon · Details TBA",
        description: "Boxing Day evening hangout bringing our Cornerstone communities together for warm fellowship.",
        category: "Community",
    },
    {
        id: "2027-12-31-ebenezer-2027-crossover",
        date: "2027-12-31",
        startTime: "21:00",
        endTime: "00:30",
        timeLabel: "Friday Night · Cross-Over",
        title: "Ebenezer 2027 (Cross-Over Service)",
        location: "Main Auditorium",
        description: "Welcoming 2028 in praise, prayer, and thanksgiving at our annual New Year's Eve Cross-Over Service.",
        category: "Worship",
        featured: true,
    },
];

export const annualProgram2027: AnnualProgramMonth[] = [
    {
        monthKey: "2027-01",
        label: "January 2027",
        items: [
            { title: "Annual Thanksgiving", when: "Jan 1–3", eventId: "2027-01-01-annual-thanksgiving", category: "Worship" },
            { title: "ACT2 / Prayer Retreat (Toronto)", when: "Jan 7–9", eventId: "2027-01-07-act2-prayer-retreat", category: "Program" },
            { title: "Panel Discussion", when: "Sun, Jan 24", eventId: "2027-01-24-panel-discussion", category: "Program" },
            { title: "Total Man: Tax Info", when: "Sun, Jan 31", eventId: "2027-01-31-total-man-tax-info", category: "Community" },
        ],
    },
    {
        monthKey: "2027-02",
        label: "February 2027",
        theme: "Family Life & Relationship — Theme: The Good Wine (John 2:10)",
        items: [
            { title: "Four Sundays in February", when: "Feb 7, 14, 21 & 28", eventId: "2027-02-07-family-life-the-good-wine", category: "Program" },
            { title: "Family Deliverance Night", when: "Fri, Feb 26", eventId: "2027-02-26-family-deliverance-night", category: "Worship" },
            { title: "Couple's Night", when: "February 2027 (Date TBA)", category: "Community" },
        ],
    },
    {
        monthKey: "2027-03",
        label: "March 2027",
        items: [
            { title: "Solemn Assembly 1", when: "Sun, Mar 14", eventId: "2027-03-14-solemn-assembly-1", category: "Worship" },
            { title: "ACT2 / WIM", when: "Mar 18–21", eventId: "2027-03-18-act2-wim", category: "Program" },
            { title: "Hymnal Service", when: "Sun, Mar 21", eventId: "2027-03-21-hymnal-service", category: "Worship" },
            { title: "Easter Sunday", when: "Sun, Mar 28", eventId: "2027-03-28-easter-sunday", category: "Worship" },
            { title: "Communities Fellowship Hangout", when: "Easter Mon, Mar 29", eventId: "2027-03-29-communities-fellowship-hangout-easter", category: "Community" },
        ],
    },
    {
        monthKey: "2027-04",
        label: "April 2027",
        items: [
            { title: "Worker's Retreat", when: "Sat, Apr 10", eventId: "2027-04-10-workers-retreat", category: "Program" },
            { title: "Young Adult Conference", when: "Apr 16–19", eventId: "2027-04-16-young-adult-conf", category: "Program" },
            { title: "Total Man", when: "Sun, Apr 25", eventId: "2027-04-25-total-man", category: "Community" },
        ],
    },
    {
        monthKey: "2027-05",
        label: "May 2027",
        items: [
            { title: "WE'27 (Woman Excel)", when: "May 8 & 9", eventId: "2027-05-08-woman-excel-27", category: "Program" },
            { title: "ACT2 / R2 / APS", when: "May 14–16", eventId: "2027-05-14-act2-r2-aps", category: "Program" },
            { title: "Total Man", when: "Sun, May 30", eventId: "2027-05-30-total-man", category: "Community" },
        ],
    },
    {
        monthKey: "2027-06",
        label: "June 2027",
        items: [
            { title: "Joint Ministers & BOD Meeting", when: "Mon, Jun 7 · 8:00 PM", eventId: "2027-06-07-joint-ministers-bod", category: "Program" },
            { title: "ACT2 Convention", when: "Jun 9–12", eventId: "2027-06-09-act2-convention", category: "Program" },
            { title: "CAC 2027", when: "Jun 24–27", eventId: "2027-06-24-cac-2027", category: "Program" },
        ],
    },
    {
        monthKey: "2027-07",
        label: "July 2027",
        items: [
            { title: "CA BBQ", when: "Thu, Jul 1", eventId: "2027-07-01-ca-bbq", category: "Community" },
            { title: "AGM & Panel Discussion", when: "Sun, Jul 11", eventId: "2027-07-11-agm", category: "Community" },
            { title: "P2 / Men's Conference", when: "Jul 16–17", eventId: "2027-07-16-p2-mens-conference", category: "Program" },
            { title: "Total Man", when: "Sun, Jul 25", eventId: "2027-07-25-total-man", category: "Community" },
        ],
    },
    {
        monthKey: "2027-08",
        label: "August 2027",
        items: [
            { title: "Kingdom Heritage", when: "Aug 14 & 15", eventId: "2027-08-14-kingdom-heritage", category: "Program" },
            { title: "Prayer Retreat", when: "Aug 27–29", eventId: "2027-08-27-prayer-retreat", category: "Worship" },
        ],
    },
    {
        monthKey: "2027-09",
        label: "September 2027",
        items: [
            { title: "Young Adult: Creation of Purpose", when: "Sat, Sep 4", eventId: "2027-09-04-young-adult-creation-of-purpose", category: "Program" },
            { title: "Regional Women Conference", when: "Sep 10–12", eventId: "2027-09-10-regional-women-conf", category: "Program" },
            { title: "Hymnal Service", when: "Sun, Sep 19", eventId: "2027-09-19-hymnal-service", category: "Worship" },
            { title: "MOVC'27 (Men of Valour)", when: "Sep 24–26", eventId: "2027-09-24-movc-27", category: "Program" },
        ],
    },
    {
        monthKey: "2027-10",
        label: "October 2027",
        theme: "Annual CA Prayer & Fasting Month (Oct 1–31)",
        items: [
            { title: "Annual Prayer & Fasting Month", when: "Oct 1–31", eventId: "2027-10-01-prayer-and-fasting-month", category: "Worship" },
            { title: "Solemn Assembly 2", when: "Sun, Oct 10", eventId: "2027-10-10-solemn-assembly-2", category: "Worship" },
            { title: "S.O.P. 2027", when: "Fri, Oct 22", eventId: "2027-10-22-sop-2027", category: "Worship" },
            { title: "Total Man", when: "Sun, Oct 31", eventId: "2027-10-31-total-man", category: "Community" },
        ],
    },
    {
        monthKey: "2027-11",
        label: "November 2027",
        items: [
            { title: "P2 / Youth Program", when: "Thu, Nov 11", eventId: "2027-11-11-p2-youth-program", category: "Program" },
            { title: "Worker's Retreat", when: "Sat, Nov 13", eventId: "2027-11-13-workers-retreat", category: "Program" },
            { title: "Grandparents Day", when: "Sun, Nov 21", eventId: "2027-11-21-grandparents-day", category: "Community" },
            { title: "Total Man", when: "Sun, Nov 28", eventId: "2027-11-28-total-man", category: "Community" },
            { title: "P2 / Women's Prayer Conf", when: "Nov 2027 (Date TBA)", category: "Worship" },
        ],
    },
    {
        monthKey: "2027-12",
        label: "December 2027",
        items: [
            { title: "Joint Ministers & BOD Meeting", when: "Mon, Dec 6 · 8:00 PM", eventId: "2027-12-06-joint-ministers-bod", category: "Program" },
            { title: "Christmas Carol", when: "Sun, Dec 19", eventId: "2027-12-19-christmas-carol", category: "Worship" },
            { title: "Annual Thanksgiving Week", when: "Dec 26 – Jan 2", eventId: "2027-12-26-annual-thanksgiving-week", category: "Worship" },
            { title: "Communities Fellowship Hangout", when: "Boxing Day Evening", eventId: "2027-12-26-communities-fellowship-hangout-boxing-day", category: "Community" },
            { title: "Ebenezer 2027 (Cross-Over Service)", when: "Fri, Dec 31", eventId: "2027-12-31-ebenezer-2027-crossover", category: "Worship" },
        ],
    },
];

export const annualProgram2027Notes = [
    "Communities Fellowship Hangout: Evenings on Easter Monday (Mar 29) and Boxing Day (Dec 26).",
    "Joint Ministers & BOD Meeting: 8:00 PM on the first Monday in June and December 2027.",
    "Annual CA Prayer & Fasting Month: October 1–31, 2027.",
    "Province 2 (P2) Programs: Men's Conference (July 16–17), March for Jesus 2027 (Aug/Sept), Arise Conference 2027, Youth Program (Nov 11), and Women's Prayer Conf (Nov 2027).",
    "New Comers Welcome: January 2028.",
];

const computePublishedMonthCount = () => {
    const today = reginaToday();
    const monthsUntilProgramEnd =
        (PROGRAM_YEAR_END.year - today.getUTCFullYear()) * 12 +
        (PROGRAM_YEAR_END.monthIndex - today.getUTCMonth()) +
        1;
    return Math.max(MIN_MONTHS_TO_PUBLISH, monthsUntilProgramEnd);
};

export const publishedMonthCount = computePublishedMonthCount();

const runsOn = (special: ChurchEvent, day: string) =>
    special.date <= day && (special.endDate ?? special.date) >= day;

// These specials ARE the Sunday service that day (same room, same 9:00–12:00 slot).
// Longer TBA conferences that touch a Sunday do not replace it.
const replacesSundayService = (day: string) =>
    specialPrograms2027.some((special) =>
        runsOn(special, day)
        && !special.endDate
        && !/\bTBA\b/i.test(special.timeLabel ?? "")
        && special.location === "Main Auditorium"
        && special.startTime === "09:00"
        && special.endTime === "12:00");

// Evening worship specials still running at 9:00 PM take the place of Power Night.
const replacesPowerNight = (day: string) =>
    specialPrograms2027.some((special) =>
        runsOn(special, day)
        && special.location === "Main Auditorium"
        && special.category === "Worship"
        && special.startTime >= "18:00"
        && (special.endTime > "21:00" || special.endTime <= special.startTime));

const buildPublishedEvents = () => {
    const today = reginaToday();
    const firstMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const lastMonth = addMonths(firstMonth, publishedMonthCount - 1);
    const lastDate = new Date(Date.UTC(lastMonth.getUTCFullYear(), lastMonth.getUTCMonth() + 1, 0));
    const events: ChurchEvent[] = [];

    for (
        let cursor = new Date(firstMonth);
        cursor <= lastDate;
        cursor.setUTCDate(cursor.getUTCDate() + 1)
    ) {
        const occurrence = new Date(cursor);
        if (occurrence < today) continue;

        if (occurrence.getUTCDay() === 0 && !replacesSundayService(dateKey(occurrence))) {
            events.push(event(occurrence, {
                slug: "sunday-service",
                startTime: "09:00",
                endTime: "12:00",
                title: "Sunday Service",
                location: "Main Auditorium",
                description: "A joyful morning of worship, prayer, fellowship, and a message from God’s word.",
                category: "Worship",
            }));
        }

        if (occurrence.getUTCDay() === 3) {
            events.push(event(occurrence, {
                slug: "mid-week-service",
                startTime: "19:00",
                endTime: "20:30",
                title: "Mid-week Service",
                location: "Main Auditorium",
                description: "Read, discuss, and grow together through a practical study of scripture.",
                category: "Program",
            }));
        }
    }

    for (let monthOffset = 0; monthOffset < publishedMonthCount; monthOffset += 1) {
        const month = addMonths(firstMonth, monthOffset);
        const lastDay = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0));
        const daysSinceFriday = (lastDay.getUTCDay() - 5 + 7) % 7;
        const lastFriday = new Date(lastDay);
        lastFriday.setUTCDate(lastDay.getUTCDate() - daysSinceFriday);

        if (lastFriday >= today && !replacesPowerNight(dateKey(lastFriday))) {
            events.push(event(lastFriday, {
                slug: "power-night",
                startTime: "21:00",
                endTime: "00:00",
                title: "Power Night",
                location: "Main Auditorium",
                description: "Our monthly night of focused prayer, worship, and intercession.",
                category: "Worship",
            }));
        }
    }

    const todayKey = dateKey(today);
    const lastKey = dateKey(lastDate);
    for (const special of specialPrograms2027) {
        const effectiveEnd = special.endDate ?? special.date;
        if (effectiveEnd >= todayKey && special.date <= lastKey) {
            events.push(special);
        }
    }

    return events.sort((left, right) => {
        const dateCmp = left.date.localeCompare(right.date);
        if (dateCmp !== 0) return dateCmp;
        const featuredCmp = Number(Boolean(right.featured)) - Number(Boolean(left.featured));
        if (featuredCmp !== 0) return featuredCmp;
        return left.startTime.localeCompare(right.startTime);
    });
};

export const calendarToday = dateKey(reginaToday());
export const churchEvents = buildPublishedEvents();

export const eventDate = (value: string) => dateFromKey(value);

export const formatEventDate = (
    value: string,
    options: Intl.DateTimeFormatOptions,
) => new Intl.DateTimeFormat("en-CA", {
    timeZone: "UTC",
    ...options,
}).format(dateFromKey(value));

export const formatEventTime = (value: string) => {
    const [hours, minutes] = value.split(":").map(Number);
    const displayHour = hours % 12 || 12;
    const period = hours >= 12 ? "PM" : "AM";
    return `${displayHour}:${String(minutes).padStart(2, "0")} ${period}`;
};
