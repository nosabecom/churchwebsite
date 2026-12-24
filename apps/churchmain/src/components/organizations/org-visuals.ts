import type { ImageMetadata } from "astro";
import ChildrenTeachers from "../../assets/community/children-teachers.jpg";
import ChoirFellowship from "../../assets/community/choir-fellowship.jpg";
import ChoirLatest from "../../assets/community/choir-latest.jpg";
import ChoirRobes from "../../assets/community/choir-robes.jpg";
import CommunityFamily from "../../assets/community/community-family.jpg";
import CommunityFoyer from "../../assets/community/community-foyer.jpg";
import CommunityOutdoors from "../../assets/community/community-outdoors.jpg";
import CongregationListening from "../../assets/community/congregation-listening.jpg";
import HeroWorship from "../../assets/community/hero-worship.jpg";
import MinistryChildren from "../../assets/community/ministry-children.jpg";
import MinistryFamily from "../../assets/community/ministry-family.jpg";
import MinistryMen from "../../assets/community/ministry-men.jpg";
import MinistryMenWorship from "../../assets/community/ministry-men-worship.jpg";
import MinistryWomen from "../../assets/community/ministry-women.jpg";
import MinistryYouth from "../../assets/community/ministry-youth.jpg";
import PrayerMoment from "../../assets/community/prayer-moment.jpg";
import SundayPraise from "../../assets/community/sunday-praise.jpg";

export type OrgTone = "pine" | "sapphire" | "umber" | "burgundy";

export interface OrgGalleryItem {
    image: ImageMetadata;
    alt: string;
    caption: string;
    position?: string;
    /** Spans the full gallery row, for group photos the standard 4:3 tile would cut off at the sides. */
    wide?: boolean;
}

export interface OrgVisual {
    image: ImageMetadata;
    alt: string;
    position: string;
    detailImage?: ImageMetadata;
    detailAlt?: string;
    detailPosition?: string;
    gallery?: OrgGalleryItem[];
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
        alt: "Men's Ministry brothers of RCCG Cornerstone Assembly gathered smiling together on stage in Saskatoon",
        position: "50% 34%",
        detailImage: MinistryMenWorship,
        detailAlt: "Men's Ministry brothers leading praise and worship together on stage at RCCG Cornerstone Assembly",
        detailPosition: "50% 38%",
        gallery: [
            {
                image: MinistryMen,
                alt: "Men's Ministry brothers gathered together at RCCG Cornerstone Assembly in Saskatoon",
                caption: "Brotherhood and fellowship — Cornerstone Men's Ministry",
                position: "50% 34%",
            },
            {
                image: MinistryMenWorship,
                alt: "Men's Ministry brothers singing and ministering together on stage",
                caption: "Lifting voices together in Sunday praise",
                position: "50% 38%",
            },
        ],
        tone: "sapphire",
        eyebrow: "Men of Valour",
        ctaLabel: "Explore Men’s Ministry",
    },
    women: {
        image: MinistryWomen,
        alt: "Cornerstone Excellent Women in matching pink “She Stands on the Word” sweatshirts smiling together around a cake at Woman Excel 2026",
        position: "45% 45%",
        tone: "pine",
        eyebrow: "Cornerstone Excellent Women",
        ctaLabel: "Explore Women’s Ministry",
    },
    children: {
        image: MinistryChildren,
        alt: "Cornerstone Assembly children’s mass choir singing on stage in matching bright green T-shirts, with a young soloist at the front",
        position: "55% 22%",
        detailImage: CommunityFamily,
        detailAlt: "A smiling young Cornerstone Assembly family holding their toddler outdoors in Saskatoon",
        detailPosition: "50% 24%",
        gallery: [
            {
                image: ChildrenTeachers,
                alt: "Children’s Ministry teachers of RCCG Cornerstone Assembly standing together on the church stage wearing green fascinators",
                caption: "Our Children’s Ministry teachers",
                position: "50% 0%",
                wide: true,
            },
            {
                image: CommunityFoyer,
                alt: "Cornerstone Assembly parents and children smiling together after Sunday service",
                caption: "Warm Sunday fellowship for every generation",
                position: "52% 40%",
            },
            {
                image: CommunityFamily,
                alt: "Young Cornerstone Assembly family smiling outdoors together",
                caption: "Growing together as families in Saskatoon",
                position: "50% 24%",
            },
            {
                image: CommunityOutdoors,
                alt: "Church families and children gathered smiling outside RCCG Cornerstone Assembly",
                caption: "Sunny Sunday moments outside Millar Avenue",
                position: "50% 36%",
            },
        ],
        tone: "burgundy",
        eyebrow: "Cornerstone Kingdom Kids",
        ctaLabel: "Explore Children’s Ministry",
    },
    "youths-teenagers": {
        image: MinistryYouth,
        alt: "Young musicians playing bass guitar and keyboards during worship at Cornerstone Assembly",
        position: "68% 18%",
        tone: "umber",
        eyebrow: "David Generation",
        ctaLabel: "Explore Youth & Teens",
    },

    // Service Units
    choir: {
        image: ChoirLatest,
        alt: "RCCG Cornerstone Assembly Choir smiling together in matching patterned jackets on stage in Saskatoon",
        position: "50% 28%",
        detailImage: ChoirRobes,
        detailAlt: "Cornerstone Assembly Choir gathered on stage in matching green and crimson choir attire",
        detailPosition: "50% 26%",
        gallery: [
            {
                image: ChoirLatest,
                alt: "RCCG Cornerstone Assembly Choir in matching jackets and berets on stage",
                caption: "The Cornerstone Assembly Choir — Saskatoon",
                position: "50% 28%",
            },
            {
                image: ChoirRobes,
                alt: "Cornerstone Assembly Choir members standing together in striped choir attire",
                caption: "Sunday ministration in unity and praise",
                position: "50% 26%",
            },
            {
                image: ChoirFellowship,
                alt: "Cornerstone Assembly Choir team smiling together on the church stage",
                caption: "Serving and growing together as a worship family",
                position: "50% 26%",
            },
        ],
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
        image: CommunityOutdoors,
        alt: "Cornerstone Assembly church family smiling together outdoors outside our Saskatoon church home",
        position: "50% 36%",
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
        image: CommunityFoyer,
        alt: "Smiling church members welcoming families in the sunlit foyer at RCCG Cornerstone Assembly",
        position: "50% 36%",
        detailImage: MinistryFamily,
        detailAlt: "Warm welcoming congregation inside the sanctuary at RCCG Cornerstone Assembly",
        detailPosition: "52% 40%",
        tone: "pine",
        eyebrow: "Hospitality & Sanctuary",
        ctaLabel: "Explore Ushering",
    },
    drama: {
        image: CongregationListening,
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
