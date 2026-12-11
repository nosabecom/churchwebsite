import type { ImageMetadata } from "astro";
import HeroWorship from "../../assets/community/hero-worship.jpg";
import MinistryFamily from "../../assets/community/ministry-family.jpg";
import MinistryMen from "../../assets/community/ministry-men.jpg";
import MinistryWomen from "../../assets/community/ministry-women.jpg";
import MinistryYouth from "../../assets/community/ministry-youth.jpg";
import PrayerMoment from "../../assets/community/prayer-moment.jpg";
import SundayPraise from "../../assets/community/sunday-praise.jpg";

export type OrgTone = "pine" | "sapphire" | "umber" | "burgundy";

export interface OrgVisual {
    image: ImageMetadata;
    alt: string;
    position: string;
    tone: OrgTone;
    eyebrow: string;
    ctaLabel: string;
}

export const HERO_VISUALS = {
    ministry: {
        image: HeroWorship,
        alt: "Congregation lifting hands together in Sunday worship at RCCG Cornerstone Assembly in Saskatoon",
        position: "50% 34%",
    },
    "service-unit": {
        image: SundayPraise,
        alt: "Sunday worship and ministry team serving together on stage at RCCG Cornerstone Assembly",
        position: "55% 38%",
    },
} as const;

const ORG_VISUAL_MAP: Record<string, OrgVisual> = {
    // Ministries
    men: {
        image: MinistryMen,
        alt: "Men of Cornerstone Assembly lifting hands in passionate Sunday worship",
        position: "52% 24%",
        tone: "sapphire",
        eyebrow: "Men of Purpose",
        ctaLabel: "Explore Men’s Ministry",
    },
    women: {
        image: MinistryWomen,
        alt: "Women of Cornerstone Assembly gathered together in Sunday service in Saskatoon",
        position: "45% 32%",
        tone: "pine",
        eyebrow: "Cornerstone Excellent Women",
        ctaLabel: "Explore Women’s Ministry",
    },
    children: {
        image: MinistryFamily,
        alt: "Families and church members engaged together during Sunday service at Cornerstone Assembly",
        position: "54% 40%",
        tone: "burgundy",
        eyebrow: "Cornerstone Kids",
        ctaLabel: "Explore Children’s Ministry",
    },
    "youths-teenagers": {
        image: MinistryYouth,
        alt: "Young musicians playing bass guitar and keyboards during worship at Cornerstone Assembly",
        position: "68% 18%",
        tone: "umber",
        eyebrow: "Next Generation",
        ctaLabel: "Explore Youth & Teens",
    },

    // Service Units
    choir: {
        image: MinistryYouth,
        alt: "Worship musicians and singers leading praise at RCCG Cornerstone Assembly",
        position: "64% 20%",
        tone: "umber",
        eyebrow: "Worship & Music",
        ctaLabel: "Explore Choir",
    },
    prayer: {
        image: PrayerMoment,
        alt: "Cornerstone Assembly members standing with lifted hands in prayer",
        position: "56% 18%",
        tone: "pine",
        eyebrow: "Intercession & Care",
        ctaLabel: "Explore Prayer",
    },
    "bible-study-sunday-school": {
        image: SundayPraise,
        alt: "Scripture teaching during Sunday worship at RCCG Cornerstone Assembly",
        position: "55% 38%",
        tone: "sapphire",
        eyebrow: "Scripture & Teaching",
        ctaLabel: "Explore Bible Study",
    },
    evangelism: {
        image: HeroWorship,
        alt: "Joyful congregation gathered in praise at RCCG Cornerstone Assembly in Saskatoon",
        position: "50% 34%",
        tone: "burgundy",
        eyebrow: "Outreach & City Care",
        ctaLabel: "Explore Evangelism",
    },
    multimedia: {
        image: SundayPraise,
        alt: "Stage lighting, audio, and visual production during Sunday service at Cornerstone Assembly",
        position: "30% 42%",
        tone: "sapphire",
        eyebrow: "Sound, Video & Live",
        ctaLabel: "Explore Multimedia",
    },
    "ushering-sanctuary-keepers": {
        image: MinistryFamily,
        alt: "Warm welcoming congregation inside the sanctuary at RCCG Cornerstone Assembly",
        position: "52% 40%",
        tone: "pine",
        eyebrow: "Hospitality & Sanctuary",
        ctaLabel: "Explore Ushering",
    },
    drama: {
        image: MinistryWomen,
        alt: "Expressive worship and creative ministry moments at RCCG Cornerstone Assembly",
        position: "46% 30%",
        tone: "umber",
        eyebrow: "Creative Storytelling",
        ctaLabel: "Explore Drama",
    },
};

export const getOrgVisual = (slug: string, name: string): OrgVisual =>
    ORG_VISUAL_MAP[slug] ?? {
        image: HeroWorship,
        alt: `${name} at RCCG Cornerstone Assembly in Saskatoon`,
        position: "50% 34%",
        tone: "pine",
        eyebrow: "Cornerstone Assembly",
        ctaLabel: `Explore ${name}`,
    };
