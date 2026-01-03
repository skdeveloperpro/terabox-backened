const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const crypto = require('crypto');

const app = express();
const PORT = 3000;

// Secure cookie storage (hidden from client)
const PROXY_COOKIE_NDUS = 'ndus=YvrU8gYteHuiSF1oOneQf1c9zfdyBmVvVfPp5ee5';

// File mapping storage: { fileId: { url, filename, timestamp } }
const fileMapping = new Map();

// Clean up old mappings after 1 hour
const MAPPING_EXPIRY = 60 * 60 * 1000; // 1 hour

// Enable CORS for local development
app.use(cors());
app.use(express.json());

// Register files and get unique IDs (hides URLs from client)
app.post('/api/register', (req, res) => {
    try {
        const { files } = req.body;

        if (!files || !Array.isArray(files)) {
            return res.status(400).json({ error: 'Invalid files array' });
        }

        const registeredFiles = files.map(file => {
            // Generate unique ID for this file
            const fileId = crypto.randomBytes(16).toString('hex');

            // Store the mapping server-side
            fileMapping.set(fileId, {
                url: file.download_link,
                filename: file.filename,
                timestamp: Date.now()
            });

            // Return file info with ID (no URL exposed)
            return {
                ...file,
                fileId: fileId,
                download_link: undefined // Remove URL from response
            };
        });

        console.log(`[Register] Registered ${registeredFiles.length} files`);

        res.json({ files: registeredFiles });
    } catch (error) {
        console.error('[Register] Error:', error);
        res.status(500).json({ error: 'Failed to register files' });
    }
});

// Clean up expired mappings periodically
setInterval(() => {
    const now = Date.now();
    let cleaned = 0;
    for (const [fileId, data] of fileMapping.entries()) {
        if (now - data.timestamp > MAPPING_EXPIRY) {
            fileMapping.delete(fileId);
            cleaned++;
        }
    }
    if (cleaned > 0) {
        console.log(`[Cleanup] Removed ${cleaned} expired file mappings`);
    }
}, 10 * 60 * 1000); // Run every 10 minutes

// Proxy endpoint for video streaming (now uses file IDs)
app.get('/api/proxy', async (req, res) => {
    try {
        const { fileId } = req.query;

        if (!fileId) {
            return res.status(400).json({ error: 'Missing fileId parameter' });
        }

        // Lookup the actual URL from server-side mapping
        const fileData = fileMapping.get(fileId);

        if (!fileData) {
            return res.status(404).json({ error: 'File not found or expired' });
        }

        const { url, filename } = fileData;

        console.log(`[Proxy] Streaming: ${filename}`);
        console.log(`[Proxy] File ID: ${fileId}`);

        // Forward the range header if present (for video seeking)
        const headers = {
            'Cookie': PROXY_COOKIE_NDUS,
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Referer': 'https://www.terabox.com/',
            'Origin': 'https://www.terabox.com'
        };

        // Support range requests for video seeking
        if (req.headers.range) {
            headers['Range'] = req.headers.range;
        }

        // Fetch from TeraBox with authentication cookie
        const response = await fetch(url, {
            method: 'GET',
            headers: headers,
            redirect: 'follow'
        });

        if (!response.ok) {
            console.error(`[Proxy] Error: ${response.status} ${response.statusText}`);
            return res.status(response.status).json({
                error: `Failed to fetch video: ${response.statusText}`
            });
        }

        // Set appropriate headers for video streaming
        res.setHeader('Content-Type', response.headers.get('content-type') || 'video/mp4');
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('Cache-Control', 'no-cache');

        // Forward content-length if available
        if (response.headers.get('content-length')) {
            res.setHeader('Content-Length', response.headers.get('content-length'));
        }

        // Forward content-range for partial content requests
        if (response.headers.get('content-range')) {
            res.setHeader('Content-Range', response.headers.get('content-range'));
            res.status(206); // Partial Content
        }

        // Set content disposition for downloads
        if (filename) {
            res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(filename)}"`);
        }

        // Stream the response
        response.body.pipe(res);

        // Handle errors during streaming
        response.body.on('error', (err) => {
            console.error('[Proxy] Stream error:', err);
            if (!res.headersSent) {
                res.status(500).json({ error: 'Stream error' });
            }
        });

    } catch (error) {
        console.error('[Proxy] Error:', error);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Internal server error' });
        }
    }
});

// Health check endpoint
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', message: 'Proxy server is running' });
});

app.listen(PORT, () => {
    console.log(`\n🚀 TeraBox Proxy Server running on http://localhost:${PORT}`);
    console.log(`📹 Video streaming endpoint: http://localhost:${PORT}/api/proxy`);
    console.log(`🔒 Cookies are securely stored on the server\n`);
});
