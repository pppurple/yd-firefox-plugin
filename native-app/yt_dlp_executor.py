#!/usr/bin/env python

import json
import locale
import logging
import os
import struct
import subprocess
import sys

logger = logging.getLogger(__name__)

BASE_YT_DIR = "<base_dir_where_yt-dlp.exe_id_located>"
DOWNLOAD_DIR = "<any_dir>"

FORMAT_FIELDS = (
    "format_id",
    "ext",
    "resolution",
    "width",
    "height",
    "fps",
    "vcodec",
    "acodec",
    "tbr",
    "vbr",
    "abr",
    "filesize",
    "filesize_approx",
    "format_note",
    "dynamic_range",
    "language",
    "protocol",
)


def configure_logging(log_file="yt-dlp-executor.log"):
    """Configure file logging for the native messaging host."""
    logging.basicConfig(filename=log_file, encoding="utf-8", level=logging.DEBUG)


def get_message(stdin_buffer=None):
    """Read a length-prefixed JSON message from stdin."""
    stream = stdin_buffer if stdin_buffer is not None else sys.stdin.buffer
    raw_length = stream.read(4)
    if len(raw_length) == 0:
        sys.exit(0)
    message_length = struct.unpack("@I", raw_length)[0]
    message = stream.read(message_length).decode("utf-8")
    logger.debug("Received message: %s", message)
    return json.loads(message)


def encode_message(message_content):
    """Encode a message dict into Native Messaging length-prefixed UTF-8 bytes."""
    # Use compact separators because Firefox rejects messages exceeding 1 MB.
    encoded_content = json.dumps(message_content, separators=(",", ":")).encode("utf-8")
    encoded_length = struct.pack("@I", len(encoded_content))
    return {"length": encoded_length, "content": encoded_content}


def send_message(encoded_message, stdout_buffer=None):
    """Write an encoded Native Messaging payload to stdout."""
    stream = stdout_buffer if stdout_buffer is not None else sys.stdout.buffer
    stream.write(encoded_message["length"])
    stream.write(encoded_message["content"])
    stream.flush()


def detect_site_type(url, extractor=""):
    """Classify the target URL/extractor into tver, youtube, or other."""
    lower_url = (url or "").lower()
    lower_ext = (extractor or "").lower()
    if "tver.jp" in lower_url or lower_ext == "tver":
        return "tver"
    if "youtube.com" in lower_url or "youtu.be" in lower_url or "youtube" in lower_ext:
        return "youtube"
    return "other"


def get_config_file(url):
    """Select the yt-dlp config filename based on the target URL."""
    site_type = detect_site_type(url)
    config_map = {
        "tver": "yt-dlp-tver.conf",
        "youtube": "yt-dlp-youtube.conf",
        "other": "yt-dlp-common.conf",
    }
    return config_map[site_type]


def compact_format(raw_fmt):
    """Extract UI-relevant fields from a yt-dlp format entry, skipping storyboards."""
    vcodec = raw_fmt.get("vcodec")
    acodec = raw_fmt.get("acodec")
    if vcodec == "none" and acodec == "none":
        return None

    compact = {}
    for field in FORMAT_FIELDS:
        value = raw_fmt.get(field)
        if value is not None and value != "":
            compact[field] = value

    if "resolution" not in compact:
        width = compact.get("width")
        height = compact.get("height")
        if width and height:
            compact["resolution"] = f"{width}x{height}"
        elif vcodec == "none":
            compact["resolution"] = "audio only"

    return compact


def build_list_response(raw_info, url):
    """Convert raw yt-dlp -J metadata into a compact list response payload."""
    extractor = raw_info.get("extractor") or raw_info.get("extractor_key") or ""
    webpage_url = raw_info.get("webpage_url") or url
    site_type = detect_site_type(webpage_url, extractor)
    title = raw_info.get("title") or ""

    formats = []
    for raw_fmt in raw_info.get("formats") or []:
        compact = compact_format(raw_fmt)
        if compact is not None:
            formats.append(compact)

    return {
        "type": "list",
        "siteType": site_type,
        "extractor": extractor,
        "webpageUrl": webpage_url,
        "title": title,
        "formats": formats,
    }


def _decode_output(data, encoding):
    """Decode subprocess bytes output while accepting str for test mocks."""
    if data is None:
        return ""
    if isinstance(data, str):
        return data
    return data.decode(encoding, errors="replace")


def run_list(url, base_yt_dir=BASE_YT_DIR):
    """Fetch format metadata as JSON via yt-dlp -J."""
    yt_dlp_exe = os.path.join(base_yt_dir, "yt-dlp.exe")
    config_file = get_config_file(url)
    command = [
        yt_dlp_exe,
        url,
        "-J",
        "--config-location",
        os.path.join(base_yt_dir, config_file),
        "--no-playlist",
        "--no-warnings",
        "--format-sort-force",
        "-S",
        "+hasvid,+ie_pref,+quality,+res,+fps",
    ]
    logger.info("command: %s", command)

    try:
        res = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
        )
    except OSError as exc:
        logger.error("Failed to run yt-dlp for list: %s", exc)
        return {"type": "list", "error": f"yt-dlp の起動に失敗しました: {exc}"}

    stderr_encoding = locale.getpreferredencoding(False) or "utf-8"
    stdout_text = _decode_output(res.stdout, "utf-8")
    stderr_text = _decode_output(res.stderr, stderr_encoding)

    if res.returncode != 0:
        err_msg = (stderr_text or stdout_text or f"exit code {res.returncode}").strip()
        logger.error("yt-dlp -J failed (%s): %s", res.returncode, err_msg)
        return {"type": "list", "error": err_msg}

    try:
        raw_info = json.loads(stdout_text)
    except json.JSONDecodeError as exc:
        logger.error("Failed to parse yt-dlp JSON output: %s", exc)
        return {"type": "list", "error": f"yt-dlp 出力の JSON パースに失敗しました: {exc}"}

    return build_list_response(raw_info, url)


def run_download(url, format_code, base_yt_dir=BASE_YT_DIR, download_dir=DOWNLOAD_DIR):
    """Execute yt-dlp download for the specified URL and format code."""
    yt_dlp_exe = os.path.join(base_yt_dir, "yt-dlp.exe")
    config_file = get_config_file(url)
    fmt_args = [] if format_code == "best" else ["-f", format_code]
    command = [
        yt_dlp_exe,
        url,
        "--config-location",
        os.path.join(base_yt_dir, config_file),
        "-P",
        download_dir,
    ] + fmt_args

    logger.info("formatCode: %s", format_code)
    logger.info("command: %s", command)

    output_encoding = locale.getpreferredencoding(False) or "utf-8"
    try:
        res = subprocess.run(
            command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            shell=False,
            encoding=output_encoding,
            errors="replace",
        )
    except OSError as exc:
        logger.error("Failed to run yt-dlp for download: %s", exc)
        return {
            "type": "download",
            "url": url,
            "formatCode": format_code,
            "error": f"yt-dlp の起動に失敗しました: {exc}",
        }

    response = {
        "type": "download",
        "url": url,
        "formatCode": format_code,
        "res": res.stdout,
    }
    if res.returncode != 0:
        err_msg = (res.stderr or res.stdout or f"exit code {res.returncode}").strip()
        logger.error("yt-dlp download failed (%s): %s", res.returncode, err_msg)
        response["error"] = err_msg
    return response


def handle_message(received_message):
    """Dispatch an incoming Native Messaging request."""
    msg_type = received_message.get("type")
    if msg_type == "list":
        return run_list(received_message["url"])
    if msg_type == "download":
        return run_download(received_message["url"], received_message["formatCode"])
    return {"type": msg_type or "unknown", "error": f"Unsupported message type: {msg_type}"}


def main():
    configure_logging()
    try:
        while True:
            received_message = get_message()
            response = handle_message(received_message)
            send_message(encode_message(response))
    except Exception as exc:
        logger.exception("An error occurred: %s", exc)


if __name__ == "__main__":
    main()
