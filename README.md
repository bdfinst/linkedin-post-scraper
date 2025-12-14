# Enhanced LinkedIn Scraper

A comprehensive LinkedIn scraper designed to extract **ALL posts since account creation** with enhanced text cleaning, engagement metrics, image downloads, and professional report generation. Features advanced post detection, comprehensive scrolling strategies, and intelligent deduplication.

## Features

- **Comprehensive post detection**: Multiple selectors to catch all post types
- **Advanced scrolling strategy**: Ensures ALL posts are loaded since account creation
- **Intelligent deduplication**: Prevents duplicate posts using multiple methods
- **Enhanced text cleaning**: Superior UI element removal and formatting
- **Progress tracking**: Real-time updates during scraping process
- **Time-based limits**: Prevents infinite scrolling with configurable timeouts
- **Better engagement extraction**: More accurate metrics collection
- **Robust error handling**: Continues scraping despite individual post errors
- **Multiple output formats**: Automatically generates JSON, Markdown, and PDF reports
- **Professional reports**: Beautiful reports with statistics, images, and comprehensive data
- **Image downloads**: Downloads and processes post images with optimization
- **Authentication support**: Email/password and cookie-based login
- **Configurable limits**: Control post count and scroll behavior

## Setup

### 1. Install Node.js dependencies

```bash
npm install
```

### 2. Install Playwright browsers

```bash
npx playwright install
```

## Configuration

### Environment Variables (Optional)

Set these environment variables for authentication:

```bash
export LINKEDIN_EMAIL="your-email@example.com"
export LINKEDIN_PASSWORD="your-password"
export LINKEDIN_COOKIES="path/to/cookies.txt"
export LINKEDIN_STATE="auth_state.json"
```

### Authentication Options

**Option 1: Manual Login (Recommended for Google/Apple/OAuth Login)**

If you log in to LinkedIn using Google, Apple, or other OAuth providers:
```bash
# Just run with --headed flag (no credentials needed)
node index.js --user "john-doe" --headed

# The browser will open and you can manually log in
# Session will be saved for future use
```

**Option 2: Email/Password Authentication**
```bash
# For users with LinkedIn email/password
node index.js --user "john-doe" --email "your@email.com" --password "your-password" --headed
```

**Option 3: Cookie Authentication**

You can use browser cookies by saving them in Netscape format to `your_linkedin_cookies.txt`.

## Usage

### Finding Your LinkedIn User ID

Your LinkedIn user ID is the unique identifier in your profile URL:
- **Profile URL:** `https://www.linkedin.com/in/john-doe/`
- **User ID:** `john-doe`

To find it:
1. Go to your LinkedIn profile (or the profile you want to scrape)
2. Look at the URL in your browser
3. The user ID is the part after `/in/` and before the next `/`

**Note:** The scraper automatically builds the URL as `https://www.linkedin.com/in/{user-id}/recent-activity/all/` to get ALL activities (posts, articles, comments, etc.)

### Basic Usage

```bash
# Basic scrape using LinkedIn user ID (text-only, no images or metrics - FASTEST)
node index.js --user "john-doe" --headed

# Scrape with images
node index.js --user "john-doe" --images --headed

# Scrape with engagement metrics
node index.js --user "john-doe" --metrics --headed

# Full scrape with images AND metrics
node index.js --user "john-doe" --images --metrics --headed

# Scrape with time limit (2 hours default)
node index.js --user "john-doe" --max-time 180 --headed

# Scrape specific number of posts with all features
node index.js --user "john-doe" --max-posts 100 --images --metrics --headed

# Generate all output formats (JSON, Markdown, PDF)
node index.js --user "john-doe" --output-format all --headed

# Generate only PDF
node index.js --user "john-doe" --output-format pdf --headed

# Generate only JSON data
node index.js --user "john-doe" --output-format json --headed

# With authentication
node index.js --user "john-doe" --email "your@email.com" --password "password" --headed

# Alternative: Use full URL instead of user ID
node index.js --url "https://www.linkedin.com/in/john-doe/recent-activity/" --headed
```

### Command Line Arguments

| Argument | Description | Default |
|----------|-------------|---------|
| `--user` | LinkedIn user ID (e.g., "john-doe") | Required* |
| `--url` | Full LinkedIn profile activity URL | Required* |
| `--max-posts` | Maximum posts to scrape | None (all) |
| `--max-time` | Maximum time in minutes | 120 (2 hours) |
| `--headed` | Run with visible browser | False |
| `--email` | LinkedIn email | From env var |
| `--password` | LinkedIn password | From env var |
| `--cookies` | Netscape cookies file | From env var |
| `--state` | Playwright storage state file | auth_state.json |
| `--images` | Download post images | **False** (disabled) |
| `--metrics` | Collect engagement metrics | **False** (disabled) |
| `--output-format` | Output format: json, markdown, pdf, all | markdown |

**Note:**
- Either `--user` OR `--url` must be provided (not both)
- `--user` is recommended for simplicity (e.g., `--user "john-doe"`)
- The user ID is the part after `/in/` in the LinkedIn URL
- Images and metrics are disabled by default for faster scraping. Enable them explicitly with `--images` and/or `--metrics` flags when needed.

## Output Files

The scraper generates these files by default:

- `linkedin_posts_raw_YYYYMMDD-HHMMSS.json` - **Checkpoint file** (saved immediately after scraping, before report generation)
- `linkedin_posts_report_YYYYMMDD-HHMMSS.md` - **Markdown report** (default output format)
- `linkedin_images/` - Downloaded images directory (if `--images` is used)
- `auth_state.json` - Saved authentication state

Additional formats available with `--output-format`:
- `linkedin_posts_enhanced_YYYYMMDD-HHMMSS.json` - Complete raw data (`--output-format json` or `--output-format all`)
- `linkedin_posts_report_YYYYMMDD-HHMMSS.pdf` - Professional PDF report (`--output-format pdf` or `--output-format all`)

### Checkpoint System

The scraper automatically saves raw post data **immediately after extraction** as a checkpoint file (`linkedin_posts_raw_*.json`). This ensures:
- ✅ No data loss if report generation fails
- ✅ Can regenerate reports from checkpoint data
- ✅ Resume capability if something goes wrong

If scraping completes but report generation fails, you can find your data in the checkpoint file.

### Report Features

#### Markdown Reports

- Comprehensive statistics (post count, engagement, word count)
- Chronologically ordered posts
- Author information and engagement metrics
- Embedded images with proper linking
- Clean formatting suitable for documentation

#### PDF Reports

- Professional layout with title page
- Summary statistics table
- Post content with proper formatting
- Embedded images with automatic scaling
- Page breaks for optimal readability
- Clickable LinkedIn URLs

## Key Improvements

### 1. Comprehensive Post Detection

- Uses 9+ different selectors to catch all post types
- Handles various LinkedIn post formats and layouts
- Detects posts that basic scrapers might miss

### 2. Advanced Scrolling Strategy

- **Intelligent scrolling**: Multiple techniques to trigger content loading
- **Time-based limits**: Prevents infinite scrolling (30-minute default)
- **Alternative loading methods**: Tries multiple approaches when regular scrolling fails
- **Progress tracking**: Real-time updates on posts found and time remaining

### 3. Enhanced Text Cleaning

- **50+ removal patterns**: Removes UI elements, buttons, metadata
- **Smart deduplication**: Prevents duplicate content using multiple methods
- **Better formatting**: Preserves meaningful content while removing noise
- **Word/character counts**: Provides content metrics

### 4. Robust Error Handling

- **Continues on errors**: Individual post failures don't stop the entire process
- **Multiple fallbacks**: Tries different extraction methods if one fails
- **Detailed logging**: Comprehensive debugging information

## Troubleshooting

If you encounter issues:

1. Run with `--headed` to see what's happening in the browser
2. Check if the URL is accessible and contains posts
3. Verify authentication credentials if scraping private content
4. LinkedIn may have updated their HTML structure - check for updates

## Requirements

- Node.js 18+
- playwright
- pdfkit
- sharp
- axios
- commander

## Legal Notice

This tool is for educational and research purposes. Ensure compliance with LinkedIn's Terms of Service and applicable laws when using this scraper.
