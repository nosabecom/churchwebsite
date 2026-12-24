import { CHURCH_LINKS } from "./church-links";

export type OrganizationKind = "ministry" | "service-unit";

export type OrganizationIcon =
    | "men"
    | "women"
    | "children"
    | "youth"
    | "music"
    | "prayer"
    | "bible"
    | "evangelism"
    | "multimedia"
    | "sanctuary"
    | "drama";

export interface OrganizationPicture {
    src: string;
    alt: string;
    caption?: string;
}

export interface Organization {
    slug: string;
    name: string;
    kind: OrganizationKind;
    icon: OrganizationIcon;
    summary: string;
    description: string[];
    email: string;
    meeting: string;
    location: string;
    pictures: OrganizationPicture[];
    websiteUrl?: string;
    websiteLabel?: string;
    /** Form that takes requests to join. Without one, the join button opens our contact page. */
    joinUrl?: string;
}

const sharedDetails = {
    email: CHURCH_LINKS.email,
    meeting: "Schedule to be confirmed",
    location: "70-3904 Millar Avenue, Saskatoon",
    pictures: [] as OrganizationPicture[],
};

export const ministries: Organization[] = [
    {
        ...sharedDetails,
        slug: "men",
        name: "Men's Ministry",
        kind: "ministry",
        icon: "men",
        summary: "Brotherhood, prayer, and practical discipleship equipping men to lead with faith and integrity.",
        description: [
            "Men of Valour gathers men across Cornerstone Assembly to grow in Scripture, pray for one another, and build honest brotherhood in Saskatoon.",
            "Whether you are new to church or looking to walk deeper in your calling at home, work, and community, there is a seat for you here.",
        ],
    },
    {
        ...sharedDetails,
        slug: "women",
        meeting: "Prayer Meeting is a WhatsApp group call every Monday at 6:00 PM. Each Sisters Circle group makes its own plans.",
        location: "Prayer Meeting is on WhatsApp. Our church home is 70-3904 Millar Avenue, Saskatoon.",
        name: "Women's Ministry",
        kind: "ministry",
        icon: "women",
        summary: "Sisterhood, fervent prayer, and our annual Woman Excel gathering empowering women to thrive in purpose.",
        description: [
            "Cornerstone Excellent Women brings women together for prayer, encouragement, biblical growth, and genuine community across every season of life.",
            "Prayer Meeting is a WhatsApp group call every Monday at 6:00 PM. To join, send us a request with your phone number.",
            "You can also find a Sisters Circle, a group of women that makes its own plans to meet. Visit our Woman Excel site for upcoming gatherings, stories, and ways to connect.",
        ],
        websiteUrl: "https://www.womanexcel.com/",
        websiteLabel: "Visit ministry website",
        joinUrl: "https://www.womanexcel.com/contact?about=prayer-meeting#contact-form",
    },
    {
        ...sharedDetails,
        slug: "children",
        name: "Children's Ministry",
        kind: "ministry",
        icon: "children",
        summary: "A joyful, Bible-centered space where kids discover God’s love every Sunday.",
        description: [
            "Cornerstone Kingdom Kids partners with families to help children learn Scripture, build friendships, and experience church as a place they love coming to.",
            "Our caring teachers create age-appropriate lessons and activities during Sunday worship.",
        ],
    },
    {
        ...sharedDetails,
        slug: "youths-teenagers",
        name: "Youths & Teenagers",
        kind: "ministry",
        icon: "youth",
        summary: "Honest conversations, real friendships, and bold faith for teenagers and young adults in Saskatoon.",
        description: [
            "David Generation — our Youth & Teenagers ministry — gives teenagers and young adults space to ask real questions, grow in Christ, and use their gifts with purpose.",
            "Join us as we build lasting friendships and walk out faith together every week.",
        ],
    },
];

export const serviceUnits: Organization[] = [
    {
        ...sharedDetails,
        slug: "choir",
        name: "Choir",
        kind: "service-unit",
        icon: "music",
        summary: "Leading the church family into heartfelt praise and Spirit-filled worship every week.",
        description: [
            "The Choir serves the congregation through vocal harmony, musicianship, and Christ-centered worship during Sunday services and special gatherings.",
            "If you sing or play an instrument and carry a heart for worship, we would love to connect with you.",
        ],
    },
    {
        ...sharedDetails,
        slug: "prayer",
        name: "Prayer",
        kind: "service-unit",
        icon: "prayer",
        summary: "Standing in the gap for our church family, Saskatoon, and every prayer request shared with us.",
        description: [
            "The Prayer unit upholds Cornerstone Assembly, its families, and our city through faithful intercession before, during, and beyond our gatherings.",
            "Members serve together in weekly prayer rhythms, Power Night, and caring follow-up on submitted prayer requests.",
        ],
    },
    {
        ...sharedDetails,
        slug: "bible-study-sunday-school",
        name: "Bible Study / Sunday School",
        kind: "service-unit",
        icon: "bible",
        summary: "Teaching and facilitating clear, practical study of Scripture for every stage of faith.",
        description: [
            "Our Bible Study / Sunday School teachers help the church grow deeply rooted in God’s word through Sunday School and mid-week Bible study.",
            "If you have a passion for Scripture and helping others understand and live out the Bible, join our teaching team.",
        ],
    },
    {
        ...sharedDetails,
        slug: "evangelism",
        name: "Evangelism",
        kind: "service-unit",
        icon: "evangelism",
        summary: "Sharing the love and good news of Jesus with our neighbors across Saskatoon.",
        description: [
            "The Evangelism unit carries the heart of the gospel beyond our walls through outreach, community care, and welcoming new believers.",
            "Together we pray for our city and look for practical, loving ways to share Christ with those around us.",
        ],
    },
    {
        ...sharedDetails,
        slug: "multimedia",
        name: "Multimedia",
        kind: "service-unit",
        icon: "multimedia",
        summary: "Powering sound, visuals, livestreams, and digital storytelling so every message reaches clearly.",
        description: [
            "The Multimedia unit runs audio, projection, cameras, livestreams, and media production for our in-person gatherings and online community.",
            "Whether you already know production gear or want to learn hands-on, we train new volunteers warmly.",
        ],
    },
    {
        ...sharedDetails,
        slug: "ushering-sanctuary-keepers",
        name: "Ushering and Sanctuary Keepers",
        kind: "service-unit",
        icon: "sanctuary",
        summary: "Creating a warm welcome and a peaceful, well-prepared sanctuary for every guest and family.",
        description: [
            "Ushering and Sanctuary Keepers are the first smiling faces at our doors and the faithful hands preparing our worship space with excellence.",
            "From greeting visitors and assisting with seating to keeping the sanctuary ready for worship, this unit makes everyone feel at home.",
        ],
    },
    {
        ...sharedDetails,
        slug: "drama",
        name: "Drama",
        kind: "service-unit",
        icon: "drama",
        summary: "Bringing biblical truth to life through creative storytelling, skits, and stage ministry.",
        description: [
            "The Drama unit uses creative acting, scriptwriting, and visual storytelling to illustrate Scripture and minister powerfully during services and special events.",
            "If you love storytelling, acting, or behind-the-scenes staging, there is a place for your creativity here.",
        ],
    },
];
