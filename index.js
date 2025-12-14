import { chromium } from 'playwright';
import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import axios from 'axios';
import sharp from 'sharp';
import crypto from 'crypto';
import PDFDocument from 'pdfkit';
import { program } from 'commander';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// =======================
// CONFIGURATION
// =======================
const DEFAULT_EMAIL = process.env.LINKEDIN_EMAIL || '';
const DEFAULT_PASSWORD = process.env.LINKEDIN_PASSWORD || '';
const DEFAULT_COOKIES_PATH = process.env.LINKEDIN_COOKIES || '';
const DEFAULT_STORAGE_STATE = process.env.LINKEDIN_STATE || 'auth_state.json';

// Create directories for downloads
const IMAGES_DIR = path.join(__dirname, 'linkedin_images');
await fsPromises.mkdir(IMAGES_DIR, { recursive: true });

// Comprehensive post selectors for better detection
const POST_SELECTORS = [
    "div[data-urn*='urn:li:activity']",
    "div[data-urn*='urn:li:ugcPost']",
    "div[data-urn*='urn:li:share']",
    "article[data-urn]",
    ".feed-shared-update-v2",
    ".feed-shared-update-v2__update-content-wrapper",
    "[data-test-id*='post']",
    ".occludable-update",
    "[data-id*='urn:li']"
];

// Enhanced text cleaning patterns
const REMOVE_PATTERNS = [
    // UI Elements
    /^Feed post number \d+$/,
    /^\d+(st|nd|rd|th)$/,
    /^Premium$/,
    /^•$/,
    /^\d+[wdhm]$/,
    /^Edited$/,
    /^Promoted$/,
    /^Suggested for you$/,
    /^Visible to anyone$/,

    // Action buttons
    /^(Follow|Connect|Message|Like|Comment|Repost|Share|Send|React|Save|Report|Copy link)$/,
    /^See more$/,
    /^\.\.\.more$/,
    /^Show more$/,
    /^Show less$/,

    // Engagement patterns
    /^\d+\s+(reaction|comment|repost|share)s?$/,
    /^\d+\s+[A-Za-z\s]+\s+and\s+\d+\s+others?$/,
    /^You and \d+ others?$/,
    /^\d+\s+(week|day|hour|month|year)s?\s+ago$/,
    /^Like\s+Comment\s+(?:Repost|Share)\s+Send$/,
    /^React\s+Comment\s+(?:Repost|Share)\s+Send$/,

    // Navigation elements
    /^View profile for .+$/,
    /^Open user in new tab$/,
    /^Open article$/,
    /^View full post$/,

    // Metadata
    /^\d+,?\d*\s+followers?$/,
    /^\d+,?\d*\s+connections?$/,
    /^Job title at .+$/,
    /^Works at .+$/,
];

/**
 * Normalize engagement count strings to integers
 */
function normalizeCount(s) {
    s = s.trim().replace(/,/g, '').replace(/\s/g, '');
    if (!s) return 0;

    const match = s.match(/(\d+(?:\.\d+)?)\s*([KkMm])?/);
    if (!match) return 0;

    const [, num, suffix] = match;
    let value = parseFloat(num);

    if (suffix && suffix.toLowerCase() === 'k') {
        value *= 1000;
    } else if (suffix && suffix.toLowerCase() === 'm') {
        value *= 1_000_000;
    }

    return Math.floor(value);
}

/**
 * Extract a unique identifier from post text for deduplication
 */
function extractPostIdFromText(text) {
    const cleanText = text.replace(/\s+/g, ' ').trim().substring(0, 200);
    return crypto.createHash('md5').update(cleanText).digest('hex').substring(0, 12);
}

/**
 * Parse relative time strings to approximate dates
 */
function parseRelativeTime(timeText) {
    if (!timeText) {
        return new Date().toISOString().split('T')[0];
    }

    const now = new Date();
    const lowerText = timeText.toLowerCase().trim();

    const match = lowerText.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/);
    if (!match) {
        return now.toISOString().split('T')[0];
    }

    const amount = parseInt(match[1]);
    const unit = match[2];

    let targetDate = new Date(now);

    switch (unit) {
        case 'second':
            targetDate.setSeconds(targetDate.getSeconds() - amount);
            break;
        case 'minute':
            targetDate.setMinutes(targetDate.getMinutes() - amount);
            break;
        case 'hour':
            targetDate.setHours(targetDate.getHours() - amount);
            break;
        case 'day':
            targetDate.setDate(targetDate.getDate() - amount);
            break;
        case 'week':
            targetDate.setDate(targetDate.getDate() - (amount * 7));
            break;
        case 'month':
            targetDate.setDate(targetDate.getDate() - (amount * 30));
            break;
        case 'year':
            targetDate.setDate(targetDate.getDate() - (amount * 365));
            break;
    }

    return targetDate.toISOString().split('T')[0];
}

/**
 * Enhanced text cleaning with better pattern recognition
 */
function enhancedTextCleaning(rawText, authorName = '') {
    const lines = rawText.split('\n').map(l => l.trim()).filter(l => l);
    const cleanedLines = [];
    const seenLines = new Set();

    // Additional patterns to remove LinkedIn-specific metadata
    const linkedinMetadataPatterns = [
        /^.*• 1st$/,
        /^Premium$/,
        /^Value Stream Architect.*$/,
        /^\d+[wdhm] •.*$/,
        /^\d+ (days?|weeks?|hours?|months?) ago.*$/,
        /^Visible to anyone.*$/,
        /^Edited$/,
        /.*Defense Unicorns.*/,
        /^.*Architect.*$/,
        /^.*• Edited •.*$/,
        /^.*on or off LinkedIn.*$/,
        /^.*Premium • 1st.*$/
    ];

    // Find the start of actual post content
    let contentStartIdx = 0;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // Skip author name and job titles
        if (authorName && (line === authorName || line.includes(authorName))) {
            contentStartIdx = i + 1;
            continue;
        }

        // Skip LinkedIn metadata patterns
        if (linkedinMetadataPatterns.some(pattern => pattern.test(line))) {
            contentStartIdx = i + 1;
            continue;
        }

        // Skip removal patterns
        if (REMOVE_PATTERNS.some(pattern => pattern.test(line))) {
            contentStartIdx = i + 1;
            continue;
        }

        // If we find a substantial line that's not metadata, this is likely the start
        if (line.length > 20 && !linkedinMetadataPatterns.some(pattern => pattern.test(line))) {
            break;
        }
    }

    // Process lines starting from content
    for (const line of lines.slice(contentStartIdx)) {
        // Skip if matches removal patterns
        if (REMOVE_PATTERNS.some(pattern => pattern.test(line))) {
            continue;
        }

        // Skip LinkedIn metadata patterns
        if (linkedinMetadataPatterns.some(pattern => pattern.test(line))) {
            continue;
        }

        // Skip author name repetitions
        if (authorName && (line === authorName || line.includes(authorName) || authorName.includes(line))) {
            continue;
        }

        // Skip very short lines
        if (line.length < 4) {
            continue;
        }

        // Skip duplicate lines
        const lineKey = line.toLowerCase().trim();
        if (seenLines.has(lineKey)) {
            continue;
        }
        seenLines.add(lineKey);

        // Clean up specific patterns
        let cleaned = line.replace(/…more$|\.\.\.more$/, '').trim();
        cleaned = cleaned.replace(/^(View|See|Show)\s+(more|less|full).*$/i, '').trim();

        if (cleaned && cleaned.length > 3) {
            cleanedLines.push(cleaned);
        }
    }

    // Join and final cleanup
    let cleanedText = cleanedLines.join('\n');

    // Remove remaining engagement footers
    const footerPatterns = [
        /\n*\d+\s+[A-Za-z\s]+\s+and\s+\d+\s+others.*$/,
        /\n*Like\s+Comment\s+(?:Repost|Share)\s+Send.*$/,
        /\n*\d+\s+reactions?\s*\d*\s*comments?\s*\d*\s*reposts?.*$/
    ];

    for (const pattern of footerPatterns) {
        cleanedText = cleanedText.replace(pattern, '');
    }

    // Remove any remaining author signatures
    if (authorName) {
        const escapedName = authorName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        cleanedText = cleanedText.replace(new RegExp(`\n*${escapedName}.*$`, 'gmi'), '');
    }

    // Normalize whitespace
    cleanedText = cleanedText.replace(/\n{3,}/g, '\n\n');
    cleanedText = cleanedText.replace(/[ \t]+/g, ' ');
    cleanedText = cleanedText.trim();

    // Create snippet
    let snippet = cleanedText.substring(0, 300);
    if (cleanedText.length > 300) {
        const sentences = snippet.split('. ');
        if (sentences.length > 1) {
            snippet = sentences.slice(0, -1).join('. ') + '.';
        }
    }

    return {
        snippet,
        full_text: cleanedText,
        word_count: cleanedText.split(/\s+/).length,
        char_count: cleanedText.length
    };
}

/**
 * Track processed posts to avoid duplicates
 */
class PostTracker {
    constructor() {
        this.seenIds = new Set();
        this.seenUrls = new Set();
        this.seenTextHashes = new Set();
    }

    isDuplicate(postId, postUrl, textHash) {
        if (this.seenIds.has(postId)) return true;
        if (this.seenUrls.has(postUrl)) return true;
        if (this.seenTextHashes.has(textHash)) return true;
        return false;
    }

    addPost(postId, postUrl, textHash) {
        this.seenIds.add(postId);
        this.seenUrls.add(postUrl);
        this.seenTextHashes.add(textHash);
    }
}

/**
 * Comprehensive scrolling strategy to ensure we get all posts
 */
async function comprehensiveScrollStrategy(page, maxPosts = null, maxTimeMinutes = 120) {
    console.log(`[info] Starting comprehensive scroll (max ${maxTimeMinutes} minutes)`);

    const startTime = Date.now();
    const maxTimeMs = maxTimeMinutes * 60 * 1000;

    let lastHeight = 0;
    let noChangeCount = 0;
    let scrollPosition = 0;
    let postsFound = 0;

    while ((Date.now() - startTime) < maxTimeMs) {
        // Method 1: Regular scroll to bottom
        await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await page.waitForTimeout(3000);

        // Method 2: Incremental scrolling
        for (let i = 0; i < 3; i++) {
            scrollPosition += 800;
            await page.evaluate((pos) => window.scrollTo(0, pos), scrollPosition);
            await page.waitForTimeout(1000);
        }

        // Check for new content
        const newHeight = await page.evaluate(() => document.body.scrollHeight);
        let currentPosts = 0;

        // Count posts using multiple selectors
        for (const selector of POST_SELECTORS) {
            try {
                const count = await page.locator(selector).count();
                currentPosts = Math.max(currentPosts, count);
            } catch (e) {
                continue;
            }
        }

        if (currentPosts > postsFound) {
            postsFound = currentPosts;
            noChangeCount = 0;
            console.log(`[info] Found ${postsFound} posts, continuing...`);
        } else {
            noChangeCount++;
        }

        // If we have enough posts
        if (maxPosts && postsFound >= maxPosts * 1.2) {
            console.log(`[info] Reached target posts (${postsFound}), stopping`);
            break;
        }

        // Try alternative methods if no new content
        if (noChangeCount >= 3) {
            console.log('[info] No new posts found, trying alternative loading methods...');

            // Scroll up and down
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.waitForTimeout(2000);
            await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
            await page.waitForTimeout(3000);

            // Try clicking "Show more" buttons
            const showMoreSelectors = [
                "button:text-matches('Show more', 'i')",
                "button:text-matches('See more', 'i')",
                "button:text-matches('Load more', 'i')",
                "[role='button']:text-matches('more', 'i')"
            ];

            for (const selector of showMoreSelectors) {
                try {
                    const buttons = await page.locator(selector).all();
                    for (const button of buttons.slice(0, 5)) {
                        if (await button.isVisible()) {
                            await button.scrollIntoViewIfNeeded();
                            await button.click();
                            await page.waitForTimeout(2000);
                            console.log('[debug] Clicked "show more" button');
                        }
                    }
                } catch (e) {
                    continue;
                }
            }

            // Re-check post count
            let newPosts = 0;
            for (const selector of POST_SELECTORS) {
                try {
                    const count = await page.locator(selector).count();
                    newPosts = Math.max(newPosts, count);
                } catch (e) {
                    continue;
                }
            }

            if (newPosts > postsFound) {
                postsFound = newPosts;
                noChangeCount = 0;
                console.log(`[info] Alternative methods found ${newPosts} posts`);
            } else {
                if (noChangeCount >= 6) {
                    console.log('[info] No new content after multiple attempts, finishing');
                    break;
                }
            }
        }

        // Progress update
        const elapsed = (Date.now() - startTime) / 1000;
        if (Math.floor(elapsed) % 10 === 0) {
            const remaining = (maxTimeMs - (Date.now() - startTime)) / 1000;
            console.log(`[progress] ${Math.floor(elapsed)}s elapsed, ${Math.floor(remaining)}s remaining, ${postsFound} posts found`);
        }
    }

    console.log(`[info] Scroll completed. Total posts detected: ${postsFound}`);
    return postsFound;
}

/**
 * Expand truncated post content
 */
async function expandPostContent(postContainer) {
    const seeMoreSelectors = [
        "button:text-matches('see more', 'i')",
        "button:text-matches('show more', 'i')",
        "span:text-matches('see more', 'i')",
        "span:text-matches('show more', 'i')",
        ".feed-shared-inline-show-more-text__button",
        ".feed-shared-text__see-more-less-toggle"
    ];

    for (const selector of seeMoreSelectors) {
        try {
            const button = postContainer.locator(selector).first();
            const count = await button.count();
            if (count > 0 && await button.isVisible()) {
                await button.scrollIntoViewIfNeeded();
                await button.click();
                await postContainer.page().waitForTimeout(1500);
                console.log('[debug] Expanded post content');
                return true;
            }
        } catch (e) {
            continue;
        }
    }
    return false;
}

/**
 * Extract author data
 */
async function extractAuthorData(postContainer) {
    const authorInfo = {
        name: '',
        title: '',
        company: '',
        profile_url: '',
        headline: ''
    };

    const nameSelectors = [
        ".update-components-actor__name",
        ".feed-shared-actor__name",
        "[data-control-name='actor'] span[aria-hidden='true']",
        ".update-components-actor__container-link",
        ".feed-shared-actor__container-link span"
    ];

    for (const selector of nameSelectors) {
        try {
            const nameEl = postContainer.locator(selector).first();
            if (await nameEl.count() > 0) {
                const nameText = await nameEl.innerText({ timeout: 1000 });
                if (nameText && nameText.trim().length > 1) {
                    authorInfo.name = nameText.trim();

                    // Try to get profile URL
                    let parentLink = nameEl.locator('..').locator('a').first();
                    if (await parentLink.count() === 0) {
                        parentLink = nameEl.locator('a').first();
                    }

                    if (await parentLink.count() > 0) {
                        const href = await parentLink.getAttribute('href');
                        if (href) {
                            let url = href;
                            if (url.startsWith('/')) {
                                url = 'https://www.linkedin.com' + url;
                            } else if (url.startsWith('//')) {
                                url = 'https:' + url;
                            }
                            authorInfo.profile_url = url;
                        }
                    }
                    break;
                }
            }
        } catch (e) {
            continue;
        }
    }

    const titleSelectors = [
        ".update-components-actor__description",
        ".feed-shared-actor__description",
        ".update-components-actor__sub-description"
    ];

    for (const selector of titleSelectors) {
        try {
            const titleEl = postContainer.locator(selector).first();
            if (await titleEl.count() > 0) {
                const titleText = await titleEl.innerText({ timeout: 1000 });
                if (titleText && titleText.trim().length > 1) {
                    authorInfo.title = titleText.trim();
                    break;
                }
            }
        } catch (e) {
            continue;
        }
    }

    return authorInfo;
}

/**
 * Extract post identifiers
 */
async function extractPostIdentifiers(postContainer, postIndex) {
    let postUrl = `#post-${postIndex}`;
    let postId = `post_${postIndex}`;

    const urlSelectors = [
        "a[href*='linkedin.com/feed/update/']",
        "a[href*='linkedin.com/activity/']",
        "a[href*='linkedin.com/posts/']",
        "[data-urn] a[href*='linkedin.com']"
    ];

    for (const selector of urlSelectors) {
        try {
            const linkEl = postContainer.locator(selector).first();
            if (await linkEl.count() > 0) {
                const href = await linkEl.getAttribute('href');
                if (href) {
                    let url = href;
                    if (url.startsWith('//')) {
                        url = 'https:' + url;
                    } else if (url.startsWith('/')) {
                        url = 'https://www.linkedin.com' + url;
                    }
                    postUrl = url;

                    const idMatch = url.match(/(?:activity|update|posts)[-/:]([^/?&]+)/);
                    if (idMatch) {
                        postId = idMatch[1];
                    }
                    break;
                }
            }
        } catch (e) {
            continue;
        }
    }

    try {
        const urn = await postContainer.getAttribute('data-urn');
        if (urn) {
            const urnMatch = urn.match(/urn:li:(?:activity|ugcPost|share):(\d+)/);
            if (urnMatch) {
                postId = urnMatch[1];
            }
        }
    } catch (e) {
        // Ignore
    }

    return { postUrl, postId };
}

/**
 * Extract timestamp
 */
async function extractTimestamp(postContainer) {
    const timestampData = { raw: '', parsed: '' };

    const timestampSelectors = [
        "time[datetime]",
        "time",
        "span[aria-label*='ago']",
        ".update-components-actor__sub-description time",
        ".feed-shared-actor__sub-description time"
    ];

    for (const selector of timestampSelectors) {
        try {
            const timeEl = postContainer.locator(selector).first();
            if (await timeEl.count() > 0) {
                const datetimeAttr = await timeEl.getAttribute('datetime');
                if (datetimeAttr) {
                    timestampData.raw = datetimeAttr;
                    timestampData.parsed = datetimeAttr;
                    break;
                }

                const timeText = await timeEl.innerText({ timeout: 1000 });
                if (timeText && timeText.trim()) {
                    timestampData.raw = timeText.trim();
                    break;
                }
            }
        } catch (e) {
            continue;
        }
    }

    return timestampData;
}

/**
 * Extract engagement metrics
 */
async function extractEngagementMetrics(postContainer) {
    let reactions = 0;
    let comments = 0;
    let reposts = 0;

    try {
        const fullText = await postContainer.innerText({ timeout: 2000 });

        // Reaction count
        const reactionSelectors = [
            ".social-details-social-counts__reactions",
            ".social-details-social-counts__social-proof-fallback-number",
            "[aria-label*='reaction']",
            ".feed-shared-social-count-reactions"
        ];

        for (const selector of reactionSelectors) {
            try {
                const elements = await postContainer.locator(selector).all();
                for (const element of elements) {
                    const ariaLabel = await element.getAttribute('aria-label');
                    if (ariaLabel) {
                        const count = normalizeCount(ariaLabel);
                        reactions = Math.max(reactions, count);
                    }

                    try {
                        const text = await element.innerText({ timeout: 1000 });
                        const count = normalizeCount(text);
                        reactions = Math.max(reactions, count);
                    } catch (e) {
                        // Ignore
                    }
                }

                if (reactions > 0) break;
            } catch (e) {
                continue;
            }
        }

        // Comment count
        const commentSelectors = [
            ".social-details-social-counts__comments",
            "[aria-label*='comment']",
            ".feed-shared-social-count-comments"
        ];

        for (const selector of commentSelectors) {
            try {
                const elements = await postContainer.locator(selector).all();
                for (const element of elements) {
                    const ariaLabel = await element.getAttribute('aria-label');
                    if (ariaLabel) {
                        const commentMatch = ariaLabel.match(/(\d+)\s*comments?/i);
                        if (commentMatch) {
                            comments = Math.max(comments, parseInt(commentMatch[1]));
                        }
                    }

                    try {
                        const text = await element.innerText({ timeout: 1000 });
                        const count = normalizeCount(text);
                        comments = Math.max(comments, count);
                    } catch (e) {
                        // Ignore
                    }
                }

                if (comments > 0) break;
            } catch (e) {
                continue;
            }
        }

        // Repost count
        const repostSelectors = [
            ".social-details-social-counts__reposts",
            "[aria-label*='repost']",
            "[aria-label*='share']",
            ".feed-shared-social-count-reposts"
        ];

        for (const selector of repostSelectors) {
            try {
                const elements = await postContainer.locator(selector).all();
                for (const element of elements) {
                    const ariaLabel = await element.getAttribute('aria-label');
                    if (ariaLabel) {
                        const count = normalizeCount(ariaLabel);
                        reposts = Math.max(reposts, count);
                    }
                }

                if (reposts > 0) break;
            } catch (e) {
                continue;
            }
        }

        // Fallback: parse from full text
        if (reactions === 0 && comments === 0 && reposts === 0) {
            const engagementPattern = /(\d+(?:,\d{3})*|\d+(?:\.\d+)?[KkMm]?)\s+(reactions?|likes?|comments?|reposts?|shares?)/gi;
            const matches = [...fullText.matchAll(engagementPattern)];

            for (const match of matches) {
                const count = normalizeCount(match[1]);
                const metricType = match[2].toLowerCase();

                if (metricType.includes('reaction') || metricType.includes('like')) {
                    reactions = Math.max(reactions, count);
                } else if (metricType.includes('comment')) {
                    comments = Math.max(comments, count);
                } else if (metricType.includes('repost') || metricType.includes('share')) {
                    reposts = Math.max(reposts, count);
                }
            }
        }
    } catch (e) {
        console.log(`[debug] Engagement extraction failed: ${e.message}`);
    }

    return { reactions, comments, reposts };
}

/**
 * Extract post images
 */
async function extractPostImages(postContainer) {
    const imageUrls = [];

    const imageSelectors = [
        "img[src*='media.licdn.com']",
        ".update-components-image img",
        ".feed-shared-image img",
        ".media-outlet img"
    ];

    for (const selector of imageSelectors) {
        try {
            const images = await postContainer.locator(selector).all();
            for (const img of images) {
                for (const attr of ['src', 'data-delayed-url', 'data-src']) {
                    const url = await img.getAttribute(attr);
                    if (url && url.includes('media.licdn.com')) {
                        let cleanUrl = url;
                        if (cleanUrl.startsWith('//')) {
                            cleanUrl = 'https:' + cleanUrl;
                        }
                        if (cleanUrl.includes('?trk=')) {
                            cleanUrl = cleanUrl.split('?trk=')[0];
                        }
                        if (!imageUrls.includes(cleanUrl)) {
                            imageUrls.push(cleanUrl);
                        }
                        break;
                    }
                }
            }
        } catch (e) {
            continue;
        }
    }

    return imageUrls;
}

/**
 * Download and process image
 */
async function downloadImage(url, postId) {
    try {
        const urlHash = crypto.createHash('md5').update(url).digest('hex').substring(0, 8);
        const filename = `post_${postId}_${urlHash}.jpg`;
        const filepath = path.join(IMAGES_DIR, filename);

        // Check if already exists
        try {
            await fsPromises.access(filepath);
            return filepath;
        } catch (e) {
            // File doesn't exist, proceed with download
        }

        const response = await axios.get(url, {
            responseType: 'arraybuffer',
            headers: {
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36'
            },
            timeout: 30000
        });

        // Process with sharp
        await sharp(response.data)
            .resize(1200, null, { withoutEnlargement: true })
            .jpeg({ quality: 85 })
            .toFile(filepath);

        console.log(`[image] Downloaded: ${filename}`);
        return filepath;
    } catch (e) {
        console.log(`[warning] Failed to download image ${url}: ${e.message}`);
        return null;
    }
}

/**
 * Extract comprehensive post data
 */
async function extractComprehensivePostData(postContainer, downloadImages, collectMetrics, postIndex) {
    try {
        // Expand content
        await expandPostContent(postContainer);

        // Extract raw text
        const rawText = await postContainer.innerText({ timeout: 3000 });

        if (rawText.trim().length < 20) {
            return null;
        }

        // Extract author
        const authorInfo = await extractAuthorData(postContainer);
        const authorName = authorInfo.name || '';

        // Clean text
        const contentData = enhancedTextCleaning(rawText, authorName);

        if (contentData.char_count < 30) {
            return null;
        }

        // Extract identifiers
        const { postUrl, postId } = await extractPostIdentifiers(postContainer, postIndex);

        // Extract timestamp
        const timestampData = await extractTimestamp(postContainer);

        // Extract engagement (optional)
        const engagementData = collectMetrics
            ? await extractEngagementMetrics(postContainer)
            : { reactions: 0, comments: 0, reposts: 0 };

        // Extract and download images
        const localImages = [];
        if (downloadImages) {
            try {
                const imageUrls = await extractPostImages(postContainer);
                for (const imgUrl of imageUrls) {
                    const localPath = await downloadImage(imgUrl, `${postIndex}_${postId}`);
                    if (localPath) {
                        localImages.push(localPath);
                    }
                }
            } catch (e) {
                console.log(`[debug] Image processing failed: ${e.message}`);
            }
        }

        // Parse timestamp
        const postTimestamp = parseRelativeTime(timestampData.raw);

        // Create post data
        return {
            id: postId,
            post_url: postUrl,
            text_snippet: contentData.snippet,
            full_text: contentData.full_text,
            word_count: contentData.word_count,
            char_count: contentData.char_count,
            timestamp_raw: timestampData.raw,
            timestamp_parsed: postTimestamp,
            author: authorInfo,
            reactions: engagementData.reactions,
            comments: engagementData.comments,
            reposts: engagementData.reposts,
            total_engagement: engagementData.reactions + engagementData.comments + engagementData.reposts,
            local_images: localImages,
            extracted_at: new Date().toISOString(),
            post_index: postIndex
        };
    } catch (e) {
        console.log(`[debug] Failed to extract post data: ${e.message}`);
        return null;
    }
}

/**
 * Parse Netscape cookies file
 */
function parseNetscapeCookies(cookiePath) {
    const cookies = [];
    const content = fs.readFileSync(cookiePath, 'utf-8');
    const lines = content.split('\n');

    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const parts = trimmed.split('\t');
        if (parts.length < 7) continue;

        const [domain, , cookiePath, secure, expiry, name, value] = parts;

        const cookie = {
            name,
            value,
            domain,
            path: cookiePath || '/',
            secure: secure.toUpperCase() === 'TRUE',
            httpOnly: false,
            sameSite: 'Lax'
        };

        try {
            cookie.expires = parseFloat(expiry);
        } catch (e) {
            // Ignore
        }

        cookies.push(cookie);
    }

    return cookies;
}

/**
 * Ensure logged in
 */
async function ensureLoggedIn(context, page, email, password, storageStatePath, headed) {
    try {
        console.log('[info] Checking authentication status...');
        await page.goto('https://www.linkedin.com/feed/', { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(3000);

        const authIndicators = [
            "[data-test-global-nav-link='me']",
            ".global-nav__me",
            "button[aria-label*='me']",
            ".global-nav__primary-link--profile",
            "img[alt*='profile']"
        ];

        for (const indicator of authIndicators) {
            if (await page.locator(indicator).first().count() > 0) {
                console.log('[info] Already authenticated');
                await context.storageState({ path: storageStatePath });
                return;
            }
        }

        if (page.url().toLowerCase().includes('feed') && !(await page.content()).includes('sign')) {
            console.log('[info] Appears to be authenticated');
            await context.storageState({ path: storageStatePath });
            return;
        }
    } catch (e) {
        console.log(`[debug] Auth check failed: ${e.message}`);
    }

    // If no credentials provided and in headed mode, allow manual login
    if ((!email || !password) && headed) {
        console.log('\n[info] ========================================');
        console.log('[info] MANUAL LOGIN REQUIRED');
        console.log('[info] ========================================');
        console.log('[info] No credentials provided - waiting for manual login');
        console.log('[info] Please log in to LinkedIn in the browser window');
        console.log('[info] You can use:');
        console.log('[info]   - Sign in with Google');
        console.log('[info]   - Sign in with Apple');
        console.log('[info]   - Email/password');
        console.log('[info]   - Any other method');
        console.log('[info] Waiting up to 3 minutes for login...');
        console.log('[info] ========================================\n');

        await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded' });

        // Wait up to 5 minutes for manual login
        for (let i = 0; i < 300; i++) {
            await page.waitForTimeout(1000);

            const currentUrl = page.url();

            // Check multiple indicators of successful login
            const onFeed = currentUrl.includes('/feed/');
            const notOnLogin = !currentUrl.includes('/login') && !currentUrl.includes('/uas/login');
            const hasProfileIndicator = await page.locator("[data-test-global-nav-link='me']").count() > 0;
            const hasNavBar = await page.locator('.global-nav').count() > 0;

            if ((onFeed || notOnLogin) && (hasProfileIndicator || hasNavBar)) {
                console.log('[info] Login detected! Saving session...');
                await page.waitForTimeout(2000); // Wait for session to stabilize
                await context.storageState({ path: storageStatePath });
                console.log('\n[success] ========================================');
                console.log('[success] Manual login successful!');
                console.log(`[success] Session saved to: ${storageStatePath}`);
                console.log('[success] Current URL: ' + currentUrl);
                console.log('[success] Future runs will use this session automatically');
                console.log('[success] ========================================\n');
                return;
            }

            // Progress indicator every 15 seconds
            if (i > 0 && i % 15 === 0) {
                const remaining = 300 - i;
                console.log(`[info] Still waiting for login... (${remaining} seconds remaining)`);
                console.log(`[info] Current URL: ${currentUrl}`);
            }
        }

        throw new Error('Manual login timed out after 5 minutes');
    }

    if (!email || !password) {
        throw new Error('Not authenticated and no credentials provided. Use --email and --password, or run with --headed for manual login.');
    }

    console.log('[info] Logging in with email/password...');
    await page.goto('https://www.linkedin.com/login', { waitUntil: 'domcontentloaded' });

    await page.fill('input#username', email);
    await page.fill('input#password', password);
    await page.click('button[type="submit"]');

    // Wait for login
    for (let i = 0; i < 60; i++) {
        await page.waitForTimeout(1000);
        if (page.url().includes('feed') || await page.locator("[data-test-global-nav-link='me']").count() > 0) {
            await context.storageState({ path: storageStatePath });
            console.log('[info] Login successful');
            return;
        }
    }

    throw new Error('Login failed or timed out');
}

/**
 * Build browser context
 */
async function buildContext(headed, storageStatePath, cookiesPath) {
    const browser = await chromium.launch({
        headless: !headed,
        args: [
            '--disable-blink-features=AutomationControlled',
            '--disable-web-security',
            '--disable-features=VizDisplayCompositor'
        ]
    });

    const contextOptions = {
        viewport: { width: 1920, height: 1080 },
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        locale: 'en-US',
        extraHTTPHeaders: {
            'Accept-Language': 'en-US,en;q=0.9'
        }
    };

    // Load storage state if exists
    try {
        await fsPromises.access(storageStatePath);
        contextOptions.storageState = storageStatePath;
    } catch (e) {
        // File doesn't exist
    }

    const context = await browser.newContext(contextOptions);
    const page = await context.newPage();

    // Load cookies if provided
    if (cookiesPath) {
        try {
            await fsPromises.access(cookiesPath);
            const cookies = parseNetscapeCookies(cookiesPath);
            if (cookies.length > 0) {
                await context.addCookies(cookies);
            }
        } catch (e) {
            console.log(`[warn] Failed to load cookies: ${e.message}`);
        }
    }

    return { browser, context, page };
}

/**
 * Enhanced LinkedIn scraper
 */
async function enhancedLinkedInScraper({
    url,
    maxPosts = null,
    maxTimeMinutes = 120,
    headed = true,
    email = '',
    password = '',
    cookiesPath = null,
    storageStatePath = 'auth_state.json',
    downloadImagesFlag = false,
    collectMetricsFlag = false
}) {
    if (maxPosts) {
        console.log(`[info] Scraping up to ${maxPosts} posts (max ${maxTimeMinutes} minutes)`);
    } else {
        console.log(`[info] Scraping ALL posts since account creation (max ${maxTimeMinutes} minutes)`);
    }

    const { browser, context, page } = await buildContext(headed, storageStatePath, cookiesPath);

    try {
        // Authentication
        if (email && password) {
            await ensureLoggedIn(context, page, email, password, storageStatePath, headed);
        } else {
            try {
                await ensureLoggedIn(context, page, '', '', storageStatePath, headed);
            } catch (e) {
                if (e.message.toLowerCase().includes('no credentials')) {
                    console.log('[info] Proceeding without authentication');
                } else {
                    throw e;
                }
            }
        }

        // Navigate to profile
        console.log(`\n[info] ========================================`);
        console.log(`[info] NAVIGATING TO PROFILE`);
        console.log(`[info] ========================================`);
        console.log(`[info] Current URL before navigation: ${page.url()}`);
        console.log(`[info] Target URL: ${url}`);
        console.log(`[info] Attempting navigation...`);

        try {
            // Use 'load' instead of 'networkidle' - LinkedIn has constant background activity
            const response = await page.goto(url, {
                waitUntil: 'load',
                timeout: 30000
            });
            console.log(`[info] Navigation response status: ${response?.status()}`);
            console.log(`[info] Navigation response URL: ${response?.url()}`);

            // Check if we were redirected
            if (response?.url() !== url && !response?.url()?.includes(url.split('/in/')[1]?.split('/')[0])) {
                console.warn(`[warning] Navigation was redirected!`);
                console.warn(`[warning] Expected: ${url}`);
                console.warn(`[warning] Got: ${response?.url()}`);
            }
        } catch (e) {
            console.error(`[error] Navigation failed: ${e.message}`);
            console.error(`[error] Attempting retry with longer timeout...`);

            // Retry once with just domcontentloaded
            try {
                await page.goto(url, {
                    waitUntil: 'domcontentloaded',
                    timeout: 30000
                });
                console.log(`[info] Retry successful`);
            } catch (retryError) {
                console.error(`[error] Retry also failed: ${retryError.message}`);
                throw retryError;
            }
        }

        // Wait for page to settle
        await page.waitForTimeout(5000);

        // Verify we're on the correct page
        const currentUrl = page.url();
        console.log(`[info] Current URL after navigation: ${currentUrl}`);
        console.log(`[info] ========================================\n`);

        if (currentUrl.includes('/feed/') && !url.includes('/feed/')) {
            console.error('[error] Still on feed page instead of profile page!');
            console.error('[error] This might happen if:');
            console.error('[error]   1. The profile URL is incorrect');
            console.error('[error]   2. You don\'t have permission to view this profile');
            console.error('[error]   3. The profile doesn\'t exist');
            throw new Error('Failed to navigate to profile page - still on feed');
        }

        if (!currentUrl.includes(url.split('/in/')[1]?.split('/')[0] || 'UNKNOWN')) {
            console.warn(`[warning] Expected URL to contain profile ID, but current URL is: ${currentUrl}`);
            console.warn(`[warning] Target URL was: ${url}`);
            console.warn(`[warning] Continuing anyway, but results may not be for the intended profile...`);
        }

        // Scroll to load posts
        await comprehensiveScrollStrategy(page, maxPosts, maxTimeMinutes);

        // Extract posts
        console.log('[info] Extracting posts with enhanced data processing...');

        let allPostContainers = [];
        for (const selector of POST_SELECTORS) {
            try {
                const containers = await page.locator(selector).all();
                if (containers.length > 0) {
                    console.log(`[info] Found ${containers.length} containers with selector: ${selector}`);
                    allPostContainers = containers;
                    break;
                }
            } catch (e) {
                continue;
            }
        }

        if (allPostContainers.length === 0) {
            console.log('[warning] No post containers found!');
            return [];
        }

        console.log(`[info] Processing ${allPostContainers.length} post containers...`);

        const tracker = new PostTracker();
        const results = [];

        for (let idx = 0; idx < allPostContainers.length; idx++) {
            if (maxPosts && results.length >= maxPosts) {
                break;
            }

            try {
                const postData = await extractComprehensivePostData(
                    allPostContainers[idx],
                    downloadImagesFlag,
                    collectMetricsFlag,
                    idx
                );

                if (!postData) {
                    continue;
                }

                const textHash = extractPostIdFromText(postData.full_text);
                if (tracker.isDuplicate(postData.id, postData.post_url, textHash)) {
                    console.log(`[debug] Skipping duplicate post ${idx}`);
                    continue;
                }

                tracker.addPost(postData.id, postData.post_url, textHash);
                results.push(postData);

                console.log(`[success] Extracted post ${results.length} [${postData.timestamp_parsed || postData.timestamp_raw || 'Unknown date'}]: ${postData.char_count} chars, ${postData.total_engagement} engagements, ${postData.local_images.length} images`);

                if (results.length % 10 === 0) {
                    console.log(`[progress] Processed ${results.length} posts so far...`);
                }
            } catch (e) {
                console.log(`[debug] Failed to process post ${idx}: ${e.message}`);
                continue;
            }
        }

        console.log(`[info] Extraction completed. Total unique posts: ${results.length}`);

        // Save raw data immediately as a checkpoint
        if (results.length > 0) {
            const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').split('.')[0];
            const checkpointFile = `linkedin_posts_raw_${timestamp}.json`;
            try {
                await fsPromises.writeFile(checkpointFile, JSON.stringify(results, null, 2), 'utf-8');
                console.log(`[checkpoint] Raw data saved to: ${checkpointFile}`);
            } catch (e) {
                console.warn(`[warning] Failed to save checkpoint: ${e.message}`);
            }
        }

        return results;
    } finally {
        await context.close();
        await browser.close();
    }
}

/**
 * Create markdown report
 */
function createMarkdownReport(posts, outputPath = null) {
    if (!outputPath) {
        const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').split('.')[0];
        outputPath = `linkedin_posts_report_${timestamp}.md`;
    }

    const sortedPosts = [...posts].sort((a, b) =>
        (b.timestamp_parsed || '').localeCompare(a.timestamp_parsed || '')
    );

    // Statistics
    const totalPosts = posts.length;
    const totalWords = posts.reduce((sum, p) => sum + (p.word_count || 0), 0);
    const totalEngagement = posts.reduce((sum, p) => sum + (p.total_engagement || 0), 0);
    const totalImages = posts.reduce((sum, p) => sum + (p.local_images?.length || 0), 0);

    const avgWords = totalPosts > 0 ? Math.floor(totalWords / totalPosts) : 0;
    const avgEngagement = totalPosts > 0 ? Math.floor(totalEngagement / totalPosts) : 0;

    const dates = posts.map(p => p.timestamp_parsed).filter(Boolean);
    const dateRange = dates.length > 0 ?
        `${Math.min(...dates)} to ${Math.max(...dates)}` : 'Unknown';

    const mdContent = [];

    mdContent.push('# LinkedIn Posts Report');
    mdContent.push('');
    mdContent.push(`**Generated on:** ${new Date().toISOString().split('T')[0]}`);
    mdContent.push(`**Date Range:** ${dateRange}`);
    mdContent.push('');
    mdContent.push('## Summary Statistics');
    mdContent.push('');
    mdContent.push(`- **Total Posts:** ${totalPosts.toLocaleString()}`);
    mdContent.push(`- **Total Words:** ${totalWords.toLocaleString()}`);
    mdContent.push(`- **Total Engagement:** ${totalEngagement.toLocaleString()}`);
    mdContent.push(`- **Total Images:** ${totalImages.toLocaleString()}`);
    mdContent.push(`- **Average Words per Post:** ${avgWords.toLocaleString()}`);
    mdContent.push(`- **Average Engagement per Post:** ${avgEngagement.toLocaleString()}`);
    mdContent.push('');
    mdContent.push('---');
    mdContent.push('');
    mdContent.push('## Posts');
    mdContent.push('');

    sortedPosts.forEach((post, i) => {
        const author = post.author || {};
        const authorName = author.name || 'Unknown Author';
        const authorTitle = author.title || '';

        mdContent.push(`### Post #${i + 1}`);
        mdContent.push('');
        mdContent.push(`**Author:** ${authorName}`);

        if (authorTitle) {
            mdContent.push(`**Title:** ${authorTitle}`);
        }

        mdContent.push(`**Date:** ${post.timestamp_parsed || 'Unknown'}`);
        mdContent.push(`**Engagement:** ${post.reactions || 0} reactions, ${post.comments || 0} comments, ${post.reposts || 0} reposts`);
        mdContent.push(`**Word Count:** ${post.word_count || 0}`);
        mdContent.push('');

        const fullText = (post.full_text || '').trim();
        if (fullText) {
            mdContent.push('**Content:**');
            mdContent.push('');
            mdContent.push(fullText);
            mdContent.push('');
        }

        const images = post.local_images || [];
        if (images.length > 0) {
            mdContent.push('**Images:**');
            images.forEach(imgPath => {
                mdContent.push(`- ![Image](${imgPath})`);
            });
            mdContent.push('');
        }

        const postUrl = post.post_url || '';
        if (postUrl && !postUrl.startsWith('#')) {
            mdContent.push(`**LinkedIn URL:** [${postUrl}](${postUrl})`);
            mdContent.push('');
        }

        mdContent.push('---');
        mdContent.push('');
    });

    fs.writeFileSync(outputPath, mdContent.join('\n'), 'utf-8');
    console.log(`[success] Markdown report saved to ${outputPath}`);
    return outputPath;
}

/**
 * Create PDF report
 */
function createPdfReport(posts, outputPath = null) {
    if (!outputPath) {
        const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').split('.')[0];
        outputPath = `linkedin_posts_report_${timestamp}.pdf`;
    }

    const sortedPosts = [...posts].sort((a, b) =>
        (b.timestamp_parsed || '').localeCompare(a.timestamp_parsed || '')
    );

    // Statistics
    const totalPosts = posts.length;
    const totalWords = posts.reduce((sum, p) => sum + (p.word_count || 0), 0);
    const totalEngagement = posts.reduce((sum, p) => sum + (p.total_engagement || 0), 0);
    const totalImages = posts.reduce((sum, p) => sum + (p.local_images?.length || 0), 0);

    const avgWords = totalPosts > 0 ? Math.floor(totalWords / totalPosts) : 0;
    const avgEngagement = totalPosts > 0 ? Math.floor(totalEngagement / totalPosts) : 0;

    const dates = posts.map(p => p.timestamp_parsed).filter(Boolean);
    const dateRange = dates.length > 0 ?
        `${Math.min(...dates)} to ${Math.max(...dates)}` : 'Unknown';

    const doc = new PDFDocument({ margin: 72 });
    doc.pipe(fs.createWriteStream(outputPath));

    // Title
    doc.fontSize(24).text('LinkedIn Posts Report', { align: 'center' });
    doc.moveDown(2);

    // Summary
    doc.fontSize(16).text('Summary Statistics');
    doc.moveDown();

    doc.fontSize(11);
    doc.text(`Generated on: ${new Date().toISOString().split('T')[0]}`);
    doc.text(`Date Range: ${dateRange}`);
    doc.text(`Total Posts: ${totalPosts.toLocaleString()}`);
    doc.text(`Total Words: ${totalWords.toLocaleString()}`);
    doc.text(`Total Engagement: ${totalEngagement.toLocaleString()}`);
    doc.text(`Total Images: ${totalImages.toLocaleString()}`);
    doc.text(`Average Words per Post: ${avgWords.toLocaleString()}`);
    doc.text(`Average Engagement per Post: ${avgEngagement.toLocaleString()}`);
    doc.addPage();

    // Posts
    doc.fontSize(16).text('Posts');
    doc.moveDown();

    sortedPosts.forEach((post, i) => {
        const author = post.author || {};
        const authorName = author.name || 'Unknown Author';
        const authorTitle = author.title || '';

        doc.fontSize(14).text(`Post #${i + 1}`);
        doc.moveDown(0.5);

        doc.fontSize(11);
        doc.text(`Author: ${authorName}`);
        if (authorTitle) {
            doc.text(`Title: ${authorTitle}`);
        }
        doc.text(`Date: ${post.timestamp_parsed || 'Unknown'}`);
        doc.text(`Engagement: ${post.reactions || 0} reactions, ${post.comments || 0} comments, ${post.reposts || 0} reposts`);
        doc.text(`Word Count: ${post.word_count || 0}`);
        doc.moveDown();

        const fullText = (post.full_text || '').trim();
        if (fullText) {
            doc.text('Content:', { continued: false });
            doc.text(fullText, { width: 450 });
            doc.moveDown();
        }

        const images = post.local_images || [];
        if (images.length > 0) {
            doc.text('Images:');
            images.forEach(imgPath => {
                try {
                    if (fs.existsSync(imgPath)) {
                        doc.image(imgPath, { fit: [400, 300] });
                        doc.moveDown(0.5);
                    }
                } catch (e) {
                    doc.text(`Image: ${path.basename(imgPath)} (error loading)`);
                }
            });
            doc.moveDown();
        }

        const postUrl = post.post_url || '';
        if (postUrl && !postUrl.startsWith('#')) {
            doc.text(`LinkedIn URL: ${postUrl}`, { link: postUrl, underline: true });
        }

        doc.moveDown();
        doc.moveTo(72, doc.y).lineTo(540, doc.y).stroke();
        doc.moveDown();

        // Add page break every 3 posts
        if ((i + 1) % 3 === 0 && i < sortedPosts.length - 1) {
            doc.addPage();
        }
    });

    doc.end();
    console.log(`[success] PDF report saved to ${outputPath}`);
    return outputPath;
}

// =======================
// CLI
// =======================
program
    .name('linkedin-scraper')
    .description('Enhanced comprehensive LinkedIn scraper')
    .option('--user <userId>', 'LinkedIn user ID (e.g., "john-doe" from linkedin.com/in/john-doe)')
    .option('--url <url>', 'Full LinkedIn profile activity URL (alternative to --user)')
    .option('--max-posts <number>', 'Maximum posts to scrape (default: all)', parseInt)
    .option('--max-time <minutes>', 'Maximum time in minutes', parseInt, 120)
    .option('--headed', 'Run with visible browser', false)
    .option('--email <email>', 'LinkedIn email', DEFAULT_EMAIL)
    .option('--password <password>', 'LinkedIn password', DEFAULT_PASSWORD)
    .option('--cookies <path>', 'Netscape cookies file', DEFAULT_COOKIES_PATH)
    .option('--state <path>', 'Storage state file', DEFAULT_STORAGE_STATE)
    .option('--images', 'Download post images', false)
    .option('--metrics', 'Collect engagement metrics (reactions, comments, reposts)', false)
    .option('--output-format <format>', 'Output format: json, markdown, pdf, all', 'markdown')
    .parse();

const options = program.opts();

// Validate that either --user or --url is provided
if (!options.user && !options.url) {
    console.error('Error: Either --user or --url must be provided');
    console.log('\nExamples:');
    console.log('  node index.js --user "john-doe"');
    console.log('  node index.js --url "https://www.linkedin.com/in/john-doe/recent-activity/"');
    process.exit(1);
}

// Build URL from user ID if provided
let targetUrl;
if (options.user) {
    // Clean up the user ID (remove any URL parts if user accidentally pasted a URL)
    let userId = options.user.trim();
    console.log(`[info] Input user ID: "${userId}"`);

    // Extract user ID from URL if full URL was provided
    const urlMatch = userId.match(/linkedin\.com\/in\/([^\/\?]+)/);
    if (urlMatch) {
        userId = urlMatch[1];
        console.log(`[info] Extracted user ID from URL: "${userId}"`);
    }

    targetUrl = `https://www.linkedin.com/in/${userId}/recent-activity/all/`;
    console.log(`[info] Target URL: ${targetUrl}`);
} else {
    targetUrl = options.url;
    console.log(`[info] Using provided URL: ${targetUrl}`);
}

// Run scraper
(async () => {
    const posts = await enhancedLinkedInScraper({
        url: targetUrl,
        maxPosts: options.maxPosts,
        maxTimeMinutes: options.maxTime,
        headed: options.headed,
        email: options.email,
        password: options.password,
        cookiesPath: options.cookies || null,
        storageStatePath: options.state,
        downloadImagesFlag: options.images || false,
        collectMetricsFlag: options.metrics || false
    });

    if (posts.length === 0) {
        console.log('\n[TROUBLESHOOTING]');
        console.log('- Try running with --headed to see what\'s happening');
        console.log('- Verify the URL contains \'/recent-activity/\' or similar');
        console.log('- Check authentication if accessing private profiles');
        console.log('- LinkedIn may require login for some profiles');
    } else {
        const timestamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').split('.')[0];

        if (options.outputFormat === 'json' || options.outputFormat === 'all') {
            const outputFile = `linkedin_posts_enhanced_${timestamp}.json`;
            await fsPromises.writeFile(outputFile, JSON.stringify(posts, null, 2), 'utf-8');
            console.log(`[success] Saved ${posts.length} posts to ${outputFile}`);
        }

        if (options.outputFormat === 'markdown' || options.outputFormat === 'all') {
            const mdFile = `linkedin_posts_report_${timestamp}.md`;
            createMarkdownReport(posts, mdFile);
        }

        if (options.outputFormat === 'pdf' || options.outputFormat === 'all') {
            const pdfFile = `linkedin_posts_report_${timestamp}.pdf`;
            createPdfReport(posts, pdfFile);
        }

        console.log(`\n[success] Generated reports for ${posts.length} posts with format: ${options.outputFormat}`);
        console.log(`Files saved with timestamp: ${timestamp}`);
    }
})();
