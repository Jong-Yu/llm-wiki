"""비밀번호·키·주민등록번호 가리기 규칙. 모든 값은 시험용 가짜다."""
import json
import unittest

from core.common.sensitive import LABELS, contains_mark, mask, mask_text, mask_units, mask_value, summary

P, K, R = LABELS["비밀번호"], LABELS["인증키"], LABELS["주민등록번호"]

HIDDEN = [  # (글, 남으면 안 되는 값)
    ("비밀번호: Fake!2026", "Fake!2026"), ("초기 비밀번호 : fake1234", "fake1234"), ("비밀번호는 fake1234입니다.", "fake1234"),
    ("비밀번호는 fake!234 이다", "fake!234"), ("비밀번호(fake1234)로 접속", "fake1234"), ("**비밀번호**: fake1234", "fake1234"),
    ("- 관리자 패스워드 = fakeadmin", "fakeadmin"), ("비번: 1234", "1234"), ("암호：qwerty99", "qwerty99"),
    ("비밀번호: Fake&pass77", "pass77"), ("비밀번호: Fake;pass77 입력", "pass77"), ("PW: fake1234", "fake1234"), ("pwd=fake1234", "fake1234"), ("password: fakesecret", "fakesecret"),
    ("DB_PASSWORD=f4keValue", "f4keValue"), ("spring.datasource.password=f4keValue", "f4keValue"),
    ('"password": "fake value 1!"', "fake value 1!"), ("password: 'f4ke'", "f4ke"), ("--password f4keValue1", "f4keValue1"),
    ("CREATE USER a IDENTIFIED BY 'fakepw12'", "fakepw12"), ("ID/PW: admin / fake1234", "fake1234"),
    ("계정/비밀번호 : admin/fakeword", "fakeword"), ("아이디: admin, 비밀번호: fake1234", "fake1234"),
    ("ID: admin<br>PW: fake12!@", "fake12!@"), ("비밀번호(초기): fake1234!", "fake1234!"), ("비밀번호 → fake1234", "fake1234"),
    ("postgresql://app:f4kePass@db.invalid:5432/x", "f4kePass"), ("jdbc:oracle:thin:scott/f4ke1@db.invalid:1521:x", "f4ke1"),
    ("api_key=0123456789abcdefFAKE", "0123456789abcdefFAKE"), ("API 키: FAKE-0123-4567-89ab", "FAKE-0123-4567-89ab"),
    ("client_secret: f4kef4kef4ke", "f4kef4kef4ke"), ("Authorization: Bearer FAKEfakeFAKEfake0123", "FAKEfakeFAKEfake0123"),
    ("값 " + "gh" + "p_" + "A1b2" * 9, "A1b2" * 9), ("AK" + "IA" + "FAKE" * 4, "FAKE" * 4),
    ("주민등록번호: 900101-1234567", "1234567"), ("홍길동 900101-1234567", "1234567"), ("900101 - 1234567", "1234567"),
    ("주민번호 9001011234567", "1234567"), ("외국인등록번호 900101-5234567", "5234567"), ("주민등록번호 900101 1234567", "1234567"),
    ("비밀번호\nfake1234", "fake1234"), ("| 항목 | 값 |\n| --- | --- |\n| 비밀번호 | fake1234 |", "fake1234"),
    ("| ID | 비밀번호 | 비고 |\n| --- | --- | --- |\n| a | fakeword | x |\n| b | fake!99 |  |", "fake"),
    ("| 서버 | ID/PW |\n|---|---|\n| WAS | admin/fake123 |", "fake123"),
    ("### 표 1\n행 1 · 열 1\n계정\n행 1 · 열 2\n비밀번호\n행 2 · 열 1\nadmin\n행 2 · 열 2\nfake1234", "fake1234"),
    ("비밀번호: fake12345\n\n로그에 fake12345 가 남았다", "fake12345"),
]

KEPT = [
    "비밀번호 입력 화면", "비밀번호: 필수 입력", "비밀번호: 8자 이상, 영문+숫자", "비밀번호: 8~20자", "비밀번호 변경 주기: 90일",
    "비밀번호: 10자리 이상", "비밀번호는 90일마다 변경한다", "비밀번호는 SHA-256으로 암호화한다", "비밀번호 : BCrypt 해시 저장",
    "비밀번호: ********", "비밀번호: <입력>", "비밀번호: CHANGE_ME", "비밀번호: [미설정]", "비밀번호: 예시입니다", "암호화: AES256",
    "password: string", "password VARCHAR(100) NOT NULL", "| password | VARCHAR(100) | 비밀번호 | NOT NULL |",
    "| 비밀번호 | 필수 | 8자 이상 |", "| 비밀번호 | USER_PW | VARCHAR(64) |", "비밀번호 오류 5회 시 잠금", "비밀번호(필수)",
    "password = request.getParameter(\"pw\")", "const password = form.password;", "this.password = password;", "password=${DB_PASSWORD}",
    "password: {{ db_password }}", "Password: Enter your password", "비밀번호 찾기 화면(SCR-0012)", "비밀번호 정책 v2.0",
    "api_key=YOUR_API_KEY_HERE", "api_key=${API_KEY}", "github_token=<GITHUB_TOKEN>", "Authorization: Bearer {token}",
    "postgresql://<user>:<password>@host/db", "토큰: 30분 후 만료", "토큰은 JWT로 발급한다", "token: String", "token = generateToken(user)",
    "OAuth2.0 토큰", "주민등록번호는 암호화하여 저장한다", "주민등록번호: 900101-1******", "요구사항 REQ-240115", "2026-12-26 09:00",
    "전화 010-1234-5678", "사업자번호 123-45-67890", "1735171200000", "https://example.invalid/a?b=1", "비밀번호: PW-001 참조",
    "sha256: " + "ab12" * 16, "비밀번호\n입력 항목이다", "| 화면ID | 비밀번호 |\n|---|---|\n| SCR-001 | Y |", "PW001 비밀번호 변경",
]


class SensitiveTests(unittest.TestCase):
    def test_values_are_hidden_and_descriptions_stay(self):
        for text, value in HIDDEN:
            with self.subTest(text):
                found, counts = mask(text)
                self.assertNotIn(value, found)
                self.assertTrue(counts and contains_mark(found))
                self.assertEqual(found.count("\n"), text.count("\n"))
                self.assertEqual(mask_text(found), found)
        for text in KEPT:
            with self.subTest(text):
                self.assertEqual(mask(text), (text, {}))

    def test_surrounding_text_is_unchanged(self):
        self.assertEqual(mask_text("ID: admin, PW: fake1234 (운영)"), f"ID: admin, PW: {P} (운영)")
        self.assertEqual(mask_text("ID/PW: admin / fake1234"), f"ID/PW: admin / {P}")
        self.assertEqual(mask_text("계정/비밀번호 : admin/fakeword"), f"계정/비밀번호 : admin/{P}")
        self.assertEqual(mask_text("비밀번호는 fake1234입니다."), f"비밀번호는 {P}입니다.")
        self.assertEqual(mask_text("홍길동(900101-1234567) 서울"), f"홍길동({R}) 서울")
        self.assertEqual(mask_text("| 비밀번호 | fake1234 | 운영 |"), f"| 비밀번호 | {P} | 운영 |")

    def test_private_key_keeps_its_line_count(self):
        text = "앞\n-----BEGIN RSA " + "PRIVATE KEY-----\nQUJD\nREVG\n-----END RSA " + "PRIVATE KEY-----\n뒤"
        found, counts = mask(text)
        self.assertEqual((found, counts), (f"앞\n{K}\n\n\n\n뒤", {"인증키": 1}))

    def test_cells_use_neighbouring_labels(self):
        def cell(row, column, content):
            return {"unit_id": f"c{row}{column}", "content": content,
                    "location": {"kind": "table_cells", "table": 1, "row": row, "column": column}}
        units, counts = mask_units([cell(1, 1, "계정"), cell(1, 2, "비밀번호"), cell(2, 1, "admin"), cell(2, 2, "fakeword"),
                                    cell(3, 1, "test"), cell(3, 2, "8자 이상")])
        self.assertEqual([unit["content"] for unit in units], ["계정", "비밀번호", "admin", P, "test", "8자 이상"])
        self.assertEqual(counts, {"비밀번호": 1})
        def sheet(address, content):
            return {"unit_id": address, "content": f"```text\n\"서버\"!{address}\n{content}\n```",
                    "location": {"kind": "cells", "sheet": "서버", "cells": address}}
        units, _ = mask_units([sheet("A1", "비밀번호"), sheet("B1", "fake1234")])
        self.assertEqual(units[1]["content"], f"```text\n\"서버\"!B1\n{P}\n```")

    def test_nested_values_and_summary(self):
        self.assertEqual(mask_value({"password": ["비밀번호: fake1234", 3, None]}), {"password": [f"비밀번호: {P}", 3, None]})
        self.assertEqual(summary({"주민등록번호": 2, "비밀번호": 1}), "비밀번호 1, 주민등록번호 2")

    def test_value_ends_where_the_next_setting_starts(self):
        self.assertEqual(mask_text("Server=a;Pwd=f4ke1;Database=b"), f"Server=a;Pwd={P};Database=b")
        self.assertEqual(mask_text("?password=f4kePass1&user=bob"), f"?password={P}&user=bob")

    def test_json_inside_a_string_stays_readable(self):
        inner = json.dumps({"content": 'DB 비밀번호: Fake"pass77\n다음 줄'}, ensure_ascii=False)
        masked = mask_value({"component": inner})["component"]
        self.assertNotIn("pass77", masked)
        self.assertTrue(json.loads(masked)["content"].endswith("\n다음 줄"))

    def test_repeated_long_text_gives_the_same_result_every_time(self):
        clean = "비밀번호 입력 화면을 연다. " * 200
        secret = clean + "비밀번호: fake1234"
        for _ in range(2):
            self.assertEqual(mask_text(clean), clean)
            self.assertEqual(mask_text(secret), clean + f"비밀번호: {P}")
            self.assertEqual(mask_value([secret, secret, clean]), [mask_text(secret), mask_text(secret), clean])

    def test_digits_inside_a_long_hexadecimal_id_stay(self):
        # 검증번호까지 우연히 맞는 13자리가 든 지문이다. 가리면 응답이 거부되고 판본 대조가 깨진다.
        value = "a29b754029b27083107069d15781a30156e192c5205124082235b51285952ca7"
        self.assertEqual(mask_value({"revision": value, "ref": f"문서@{value}"}), {"revision": value, "ref": f"문서@{value}"})
        self.assertEqual(mask_text("5205124082235"), R)


if __name__ == "__main__":
    unittest.main()
