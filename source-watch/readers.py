"""Read the ten public newsroom sources without account credentials."""
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from html.parser import HTMLParser
import json
import re
import subprocess
from urllib.parse import urljoin
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

IG = "https://www.instagram.com/hm_son7/"
YT = "https://www.youtube.com/@MrBeast/videos"
ATOM = "{http://www.w3.org/2005/Atom}"

def fetch(url):
    request = Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urlopen(request, timeout=15) as response:
        return response.read(), response.url


def item(title, published, url):
    return {
        "title": title,
        "published": published.astimezone(timezone.utc).isoformat(),
        "url": url,
    }


def blog():
    data, _ = fetch("https://seths.blog/feed/")
    return [
        item(node.findtext("title"), parsedate_to_datetime(node.findtext("pubDate")),
             node.findtext("link"))
        for node in ET.fromstring(data).findall("./channel/item")
    ]


def youtube():
    data, _ = fetch(YT)
    channel = re.search(rb'/feeds/videos\.xml\?channel_id=([\w-]+)', data)
    if not channel:
        raise ValueError(f"{YT}에서 채널 ID를 확인하지 못했습니다")
    feed = "https://www.youtube.com/feeds/videos.xml?channel_id=" + channel[1].decode()
    data, _ = fetch(feed)
    return [
        item(node.findtext(ATOM + "title"),
             datetime.fromisoformat(node.findtext(ATOM + "published")),
             node.find(ATOM + "link").attrib["href"])
        for node in ET.fromstring(data).findall(ATOM + "entry")
        if "/watch?v=" in node.find(ATOM + "link").attrib["href"]
    ]


class InstagramScripts(HTMLParser):
    """Read Instagram's public embed data from its JSON script elements."""

    def __init__(self):
        super().__init__()
        self.in_script = False
        self.payloads = []

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.in_script = True

    def handle_endtag(self, tag):
        if tag == "script":
            self.in_script = False

    def handle_data(self, data):
        if self.in_script and "graphql_media" in data:
            script = data.strip()
            marker = re.search(r'\bs\.handle\(\s*(?=\{)', script)
            if marker:
                script = script[marker.end():]
            if script.startswith(("{", "[")):
                payload, _ = json.JSONDecoder().raw_decode(script)
                self.payloads.append(payload)


def instagram_media(value):
    if isinstance(value, dict):
        yield from value.get("graphql_media", [])
        for child in value.values():
            yield from instagram_media(child)
    elif isinstance(value, list):
        for child in value:
            yield from instagram_media(child)
    elif isinstance(value, str) and "graphql_media" in value:
        try:
            decoded = json.loads(value)
        except ValueError:
            return
        yield from instagram_media(decoded)


def summary(text, fallback):
    line = " ".join((text or "").split())
    if line in {"🤦", "🤦‍♂️", "🤦‍♀️"}:
        return "얼굴을 손으로 가리는 이모지 게시"
    return (line[:100] + ("…" if len(line) > 100 else "")) if line else fallback


def instagram():
    url = IG + "embed/"
    data, final_url = fetch(url)
    scripts = InstagramScripts()
    scripts.feed(data.decode("utf-8"))
    rows = []
    for payload in scripts.payloads:
        for entry in instagram_media(payload):
            post = entry["shortcode_media"]
            if post["owner"].get("username") != "hm_son7":
                continue
            captions = post["edge_media_to_caption"]["edges"]
            caption = captions[0]["node"]["text"] if captions else ""
            rows.append(item(summary(caption, "캡션 없는 Instagram 게시물"),
                             datetime.fromtimestamp(post["taken_at_timestamp"], timezone.utc),
                             "https://www.instagram.com/p/" + post["shortcode"] + "/"))
    if not rows:
        raise ValueError(f"{url} → {final_url}에서 게시물을 확인하지 못했습니다")
    return rows


def x_posts():
    result = subprocess.run(["lab-x-watch", "elonmusk"], capture_output=True,
                            text=True, check=True, timeout=25)
    payload = json.loads(result.stdout)
    if payload["status"] != "ready":
        raise ValueError("중앙 수집 상태 " + payload["status"])
    checked = datetime.fromisoformat(payload["checkedAt"])
    if payload.get("stale") or datetime.now(timezone.utc) - checked > timedelta(hours=2):
        raise ValueError("중앙 수집 결과가 오래됨 (" + payload["checkedAt"] + ")")
    return [
        item(summary(post.get("text"), post.get("title") or "내용 확인 필요"),
             datetime.fromisoformat(post["published"]), post["url"])
        for post in payload["items"]
    ]


SEOUL = "https://www.seoul.go.kr/news/news_report.do"
PRESIDENT = "https://www.korea.kr/briefing/presidentList.do"
WHITE_HOUSE = "https://www.whitehouse.gov/releases/"
SAMSUNG = "https://api.samsungmobilepress.com/press-releases/"
MOFE = ("https://www.korea.kr/briefing/pressReleaseList.do"
        "?repCode=A00041&repCodeType=%EC%A0%95%EB%B6%80%EB%B6%80%EC%B2%98")
DART = "https://dart.fss.or.kr/api/companyRSS.xml?crpCd=00126380"
KOREAN_DATE = r"\d{4}[-.]\d{2}[-.]\d{2}"


def page(url):
    data, _ = fetch(url)
    return data.decode("utf-8")


def plain(html):
    return " ".join(unescape(re.sub(r"<[^>]+>", " ", html)).split())


def dated(title, published, url):
    if not title or not url.startswith("https://"):
        raise ValueError("게시물 제목 또는 링크 형식이 올바르지 않습니다")
    return {"title": title, "published": published, "url": url}


def seoul():
    rows = []
    pattern = r"""fnTbbsView\('(\d+)'\);[^>]*>(.*?)</a>.*?(""" + KOREAN_DATE + r")\s*</td>"
    for post_id, title, day in re.findall(pattern, page(SEOUL), re.S):
        rows.append(dated(plain(title), day, f"{SEOUL}?nttNo={post_id}"))
    return rows


def korea_briefing(url, detail_page):
    rows = []
    pattern = (rf'<a\b[^>]*href="(/briefing/{detail_page}\.do\?newsId=\d+)[^"]*"[^>]*>'
               r'(.*?)</a>(\s*</td>\s*<td>\s*<span class="date">[^<]+</span>)?')
    for link, body, adjacent_date in re.findall(pattern, page(url), re.S):
        title = re.search(r"<strong\b[^>]*>(.*?)</strong>", body, re.S)
        if not title:
            continue
        source_date = re.search(rf">\s*({KOREAN_DATE})\s*<", body + adjacent_date)
        if not source_date:
            continue
        rows.append(dated(plain(title[1]), source_date[1].replace(".", "-"), urljoin(url, link)))

    return rows


def white_house():
    rows = []
    pattern = (r'<h2\b[^>]*wp-block-post-title[^>]*>\s*<a href="([^"]+)"[^>]*>(.*?)</a>\s*</h2>'
               r'(?:(?!</li>).)*?<time datetime="([^"]+)"')
    for link, title, published in re.findall(pattern, page(WHITE_HOUSE), re.S):
        rows.append(dated(plain(title), datetime.fromisoformat(published).isoformat(), link))
    return rows


def samsung():
    rows = []
    pattern = (r'<a href="(/press-releases/[^"]+)"[^>]*class="contents"[^>]*>\s*'
               r'<p class="date">(.*?)</p>\s*<p class="title">(.*?)</p>')
    for link, day, title in re.findall(pattern, page(SAMSUNG), re.S):
        published = datetime.strptime(plain(day), "%B %d, %Y").date().isoformat()
        rows.append(dated(plain(title), published, urljoin(SAMSUNG, link)))
    return rows


def dart():
    data, _ = fetch(DART)
    root = ET.fromstring(data)
    channel = root.find("channel")
    if channel is None or "삼성전자" not in (channel.findtext("title") or ""):
        raise ValueError("삼성전자 공시 RSS임을 확인할 수 없습니다")
    return [
        item(node.findtext("title"), parsedate_to_datetime(node.findtext("pubDate")),
             node.findtext("link"))
        for node in channel.findall("item")
    ]


SOURCES = {
    "소셜·블로그": {
        "세스 고딘 블로그": ("https://seths.blog/", blog),
        "손흥민 인스타그램": (IG, instagram),
        "미스터비스트 유튜브": (YT, youtube),
        "일론 머스크 X": ("https://x.com/elonmusk", x_posts),
    },
    "보도자료·공시": {
        "서울시 보도자료": (SEOUL, seoul),
        "청와대 브리핑": (PRESIDENT, lambda: korea_briefing(PRESIDENT, "presidentView")),
        "백악관 보도자료": (WHITE_HOUSE, white_house),
        "삼성전자 보도자료": (SAMSUNG, samsung),
        "재정경제부 보도자료": (MOFE, lambda: korea_briefing(MOFE, "pressReleaseView")),
        "삼성전자 공시": (DART, dart),
    },
}
