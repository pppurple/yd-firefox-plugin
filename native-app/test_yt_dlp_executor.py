import io
import json
import os
import struct
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.dirname(__file__))
import yt_dlp_executor as executor


class TestSiteDetectionAndConfig(unittest.TestCase):
    def test_detect_site_type(self):
        self.assertEqual(executor.detect_site_type("https://tver.jp/episodes/ep123"), "tver")
        self.assertEqual(executor.detect_site_type("https://example.com/v", "TVer"), "tver")
        self.assertEqual(executor.detect_site_type("https://www.youtube.com/watch?v=abc&list=xyz"), "youtube")
        self.assertEqual(executor.detect_site_type("https://youtu.be/abc"), "youtube")
        self.assertEqual(executor.detect_site_type("https://example.com/v", "Youtube"), "youtube")
        self.assertEqual(executor.detect_site_type("https://www.nicovideo.jp/watch/sm9"), "other")

    def test_get_config_file(self):
        self.assertEqual(executor.get_config_file("https://tver.jp/episodes/ep123"), "yt-dlp-tver.conf")
        self.assertEqual(executor.get_config_file("https://www.youtube.com/watch?v=abc"), "yt-dlp-youtube.conf")
        self.assertEqual(executor.get_config_file("https://youtu.be/abc"), "yt-dlp-youtube.conf")
        self.assertEqual(executor.get_config_file("https://vimeo.com/123"), "yt-dlp-common.conf")


class TestFormatCompaction(unittest.TestCase):
    def test_skips_storyboard_formats(self):
        storyboard = {"format_id": "sb0", "ext": "mhtml", "vcodec": "none", "acodec": "none"}
        self.assertIsNone(executor.compact_format(storyboard))

    def test_computes_resolution_fallbacks(self):
        video = {"format_id": "v1", "ext": "mp4", "width": 1280, "height": 720, "vcodec": "avc1", "acodec": "none"}
        self.assertEqual(executor.compact_format(video)["resolution"], "1280x720")

        audio = {"format_id": "a1", "ext": "m4a", "vcodec": "none", "acodec": "mp4a.40.2", "abr": 128}
        self.assertEqual(executor.compact_format(audio)["resolution"], "audio only")

    def test_build_list_response_strips_bloat(self):
        raw_info = {
            "extractor": "Youtube",
            "webpage_url": "https://www.youtube.com/watch?v=abc",
            "title": "Sample Video",
            "automatic_captions": {"en": [{"url": "x" * 100000}]},
            "thumbnails": [{"url": "y" * 100000}],
            "formats": [
                {"format_id": "sb0", "ext": "mhtml", "vcodec": "none", "acodec": "none"},
                {
                    "format_id": "137",
                    "ext": "mp4",
                    "resolution": "1920x1080",
                    "fps": 30,
                    "vcodec": "avc1.640028",
                    "acodec": "none",
                    "filesize": 1024000,
                    "tbr": 2500.0,
                    "format_note": "1080p",
                    "dynamic_range": "SDR",
                    "extra_unused": "z" * 50000,
                },
            ],
        }
        payload = executor.build_list_response(raw_info, "https://www.youtube.com/watch?v=abc")
        self.assertEqual(payload["type"], "list")
        self.assertEqual(payload["siteType"], "youtube")
        self.assertEqual(payload["title"], "Sample Video")
        self.assertEqual(len(payload["formats"]), 1)
        self.assertEqual(payload["formats"][0]["format_id"], "137")
        self.assertNotIn("extra_unused", payload["formats"][0])
        self.assertLess(len(executor.encode_message(payload)["content"]), 1024)


class TestSubprocessExecution(unittest.TestCase):
    @patch("yt_dlp_executor.subprocess.run")
    def test_run_list_uses_shell_false_and_json_flag(self, mock_run):
        mock_run.return_value = MagicMock(
            returncode=0,
            stdout=json.dumps(
                {
                    "extractor": "TVer",
                    "webpage_url": "https://tver.jp/episodes/ep1",
                    "title": "番組タイトル",
                    "formats": [
                        {"format_id": "v-1080", "ext": "mp4", "resolution": "1920x1080", "vcodec": "avc1", "acodec": "none"},
                        {"format_id": "a-128", "ext": "m4a", "vcodec": "none", "acodec": "mp4a", "abr": 128},
                    ],
                }
            ).encode("utf-8"),
            stderr=b"",
        )
        url = "https://tver.jp/episodes/ep1?foo=1&bar=2"
        res = executor.run_list(url, base_yt_dir="C:\\yt")

        args, kwargs = mock_run.call_args
        self.assertEqual(kwargs["shell"], False)
        self.assertIn("-J", args[0])
        self.assertIn("--config-location", args[0])
        self.assertIn("C:\\yt\\yt-dlp-tver.conf", args[0])
        self.assertIn("--no-playlist", args[0])
        self.assertIn(url, args[0])
        self.assertEqual(res["siteType"], "tver")
        self.assertEqual(len(res["formats"]), 2)

    @patch("yt_dlp_executor.subprocess.run")
    def test_run_list_error_returns_error_payload(self, mock_run):
        mock_run.return_value = MagicMock(returncode=1, stdout=b"", stderr=b"ERROR: Unsupported URL")
        res = executor.run_list("https://example.com/bad", base_yt_dir="C:\\yt")
        self.assertEqual(res["type"], "list")
        self.assertIn("Unsupported URL", res["error"])

    @patch("yt_dlp_executor.locale.getpreferredencoding", return_value="cp932")
    @patch("yt_dlp_executor.subprocess.run")
    def test_run_list_decodes_cp932_stderr(self, mock_run, _mock_enc):
        mock_run.return_value = MagicMock(
            returncode=1,
            stdout=b"",
            stderr="エラー: 取得できません".encode("cp932"),
        )
        res = executor.run_list("https://www.youtube.com/watch?v=abc", base_yt_dir="C:\\yt")
        self.assertEqual(res["error"], "エラー: 取得できません")
        args, _ = mock_run.call_args
        self.assertIn("C:\\yt\\yt-dlp-youtube.conf", args[0])

    @patch("yt_dlp_executor.subprocess.run")
    def test_run_download_tver_combo_and_best(self, mock_run):
        mock_run.return_value = MagicMock(returncode=0, stdout="ok", stderr="")
        res_combo = executor.run_download(
            "https://tver.jp/episodes/ep1",
            "v-1080+a-128",
            base_yt_dir="C:\\yt",
            download_dir="D:\\dl",
        )
        args, kwargs = mock_run.call_args
        self.assertEqual(kwargs["shell"], False)
        self.assertEqual(args[0][-2:], ["-f", "v-1080+a-128"])
        self.assertIn("yt-dlp-tver.conf", args[0][3])
        self.assertEqual(res_combo["url"], "https://tver.jp/episodes/ep1")
        self.assertEqual(res_combo["formatCode"], "v-1080+a-128")

        executor.run_download(
            "https://www.youtube.com/watch?v=abc&list=123",
            "best",
            base_yt_dir="C:\\yt",
            download_dir="D:\\dl",
        )
        args2, kwargs2 = mock_run.call_args
        self.assertNotIn("-f", args2[0])
        self.assertIn("yt-dlp-youtube.conf", args2[0][3])
        self.assertTrue(kwargs2["encoding"])


class TestNativeMessagingIO(unittest.TestCase):
    def test_message_round_trip(self):
        payload = {"type": "list", "url": "https://tver.jp/episodes/ep1"}
        encoded = executor.encode_message(payload)
        buf = io.BytesIO()
        executor.send_message(encoded, stdout_buffer=buf)
        buf.seek(0)
        decoded = executor.get_message(stdin_buffer=buf)
        self.assertEqual(decoded, payload)

        raw = buf.getvalue()
        length = struct.unpack("@I", raw[:4])[0]
        self.assertEqual(length, len(raw[4:]))


if __name__ == "__main__":
    unittest.main()
