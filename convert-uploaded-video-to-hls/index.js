const functions = require('@google-cloud/functions-framework');
const { Storage } = require('@google-cloud/storage');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const FFMPEG_PATH = "/workspace/bin/ffmpeg"; // Chemin fixe en Cloud Function
e
const storage = new Storage();
const TMP_DIR = '/tmp';

// Function CloudEvent
functions.cloudEvent('convertVideoToHls', async cloudEvent => {
    const file = cloudEvent.data;
    const bucketName = file.bucket;
    const filePath = file.name;
    const contentType = file.contentType || '';
    const fileName = path.basename(filePath);
    const bucket = storage.bucket(bucketName);

    console.log(`📦 Fichier détecté : gs://${bucketName}/${filePath}`);

    // ⏩ Ignorer les fichiers non vidéo
    if (!contentType.startsWith('video/')) {
        console.log(`Ignoré : ${contentType} n'est pas une vidéo.`);
        return;
    }

    // ⏩ Ignorer les fichiers déjà HLS
    if (fileName.endsWith('.m3u8') || fileName.endsWith('.ts')) {
        console.log('Ignoré : fichier HLS déjà traité.');
        return;
    }

    // 1️⃣ Télécharger la vidéo dans /tmp
    const tmpInputPath = path.join(TMP_DIR, fileName);
    const outputDir = path.join(TMP_DIR, 'hls');
    fs.mkdirSync(outputDir, { recursive: true });

    console.log(`⬇️ Téléchargement du fichier...`);
    await bucket.file(filePath).download({ destination: tmpInputPath });
    console.log(`✅ Téléchargé : ${tmpInputPath}`);

    // 2️⃣ Conversion en HLS avec FFmpeg
    const playlistPath = path.join(outputDir, 'playlist.m3u8');
    const segmentPattern = path.join(outputDir, 'segment_%03d.ts');

    console.log(`🎬 Conversion en HLS...`);
    await new Promise((resolve, reject) => {
        const ffmpeg = spawn(FFMPEG_PATH, [
            '-i', tmpInputPath,
            '-c:v', 'h264',
            '-c:a', 'aac',
            '-b:v', '2500k',
            '-b:a', '128k',
            '-hls_time', '6',
            '-hls_list_size', '0',
            '-hls_segment_filename', segmentPattern,
            playlistPath
        ]);

        ffmpeg.stdout.on('data', d => console.log(d.toString()));
        ffmpeg.stderr.on('data', d => console.log(d.toString()));
        ffmpeg.on('close', code => {
            if (code === 0) {
                console.log('✅ Conversion HLS terminée.');
                resolve();
            } else {
                reject(new Error(`FFmpeg a échoué avec le code ${code}`));
            }
        });
    });

    // 3️⃣ Upload playlist + segments dans le même dossier GCS que la vidéo
    const outputDirInGcs = path.dirname(filePath);
    console.log(`⬆️ Upload dans ${outputDirInGcs}/ ...`);

    const localFiles = fs.readdirSync(outputDir);
    for (const file of localFiles) {
        const localPath = path.join(outputDir, file);
        const remotePath = path.join(outputDirInGcs, file);

        await bucket.upload(localPath, {
            destination: remotePath,
            public: true,
            metadata: {
                cacheControl: 'public, max-age=3600',
            },
        });

        console.log(`✅ Uploadé : ${remotePath}`);
    }

    // 4️⃣ Nettoyage local
    fs.unlinkSync(tmpInputPath);
    for (const f of fs.readdirSync(outputDir)) {
        fs.unlinkSync(path.join(outputDir, f));
    }
    fs.rmdirSync(outputDir);

    console.log(`🎉 Conversion HLS terminée pour gs://${bucketName}/${filePath}`);
});
