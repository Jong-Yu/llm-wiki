"""템플릿 갤러리 정보(분류·예시 질문·첫 장 그림·쓰인 횟수·별표)를 HTTP로 검증한다."""

import json
import unittest
from uuid import uuid4

from core.tests.poc_storage import test_templates_http as base

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class TemplateGallery(unittest.TestCase):
    setUp = base.TemplateHTTP.setUp
    update = base.TemplateHTTP.update

    def gallery_create(self, **extra):
        data = {"request_id": uuid4().hex, "name": "회의록 양식", "instructions": "",
                "category": "회의", "example_questions": json.dumps(["지난 회의 정리해 줘"], ensure_ascii=False), **extra}
        files = {"file": ("양식.txt", b"Title: {{title}}", "application/octet-stream"),
                 "thumbnail": ("thumbnail.png", PNG, "image/png")}
        return self.client.post(self.prefix, headers=self.headers, data=data, files=files)

    def test_category_examples_thumbnail_usage_and_star(self):
        created = self.gallery_create()
        self.assertEqual(created.status_code, 201, created.text)
        first = created.json()["data"]["template"]
        self.assertEqual(first["category"], "회의")
        self.assertEqual(first["example_questions"], ["지난 회의 정리해 줘"])
        self.assertEqual(first["thumbnail"]["size_bytes"], len(PNG))
        path = self.prefix + "/" + first["id"]
        image = self.client.get(path + "/versions/" + first["revision"] + "/thumbnail", headers=self.headers)
        self.assertEqual(image.status_code, 200, image.text)
        self.assertEqual(image.content, PNG)

        # 파일 없이 이름만 바꾸면 분류·예시·그림을 그대로 둔다.
        renamed = self.update(first).json()["data"]["template"]
        self.assertEqual((renamed["category"], renamed["example_questions"], renamed["thumbnail"]),
                         (first["category"], first["example_questions"], first["thumbnail"]))
        # 양식 파일만 바꾸면 옛 그림은 맞지 않으므로 뺀다.
        replaced = self.client.put(path, headers=self.headers,
            data={"request_id": uuid4().hex, "expected_revision": renamed["revision"], "name": "새 양식",
                  "instructions": "", "category": ""},
            files={"file": ("양식.txt", b"Name: {{name}}", "application/octet-stream")}).json()["data"]["template"]
        self.assertIsNone(replaced["thumbnail"])
        self.assertEqual(replaced["category"], "")
        missing = self.client.get(path + "/versions/" + replaced["revision"] + "/thumbnail", headers=self.headers)
        self.assertEqual(missing.status_code, 404, missing.text)

        listed = self.client.get(self.prefix, headers=self.headers).json()["data"]["items"][0]
        self.assertEqual((listed["usage_count"], listed["starred"]), (0, False))
        star = self.client.post(path + "/star", headers=self.headers, json={"starred": True})
        self.assertEqual(star.status_code, 200, star.text)
        field = self.client.get(path, headers=self.headers).json()["data"]["generation"]["fields"][0]["id"]
        content = "```wiki-template-result\n" + json.dumps({
            "version": 1, "replacements": [{"id": field, "text": "Name: 완성"}]}) + "\n```"
        rendered = self.client.post(path + "/versions/" + replaced["revision"] + "/render", headers=self.headers,
                                    json={"content": content})
        self.assertEqual(rendered.status_code, 200, rendered.text)
        listed = self.client.get(self.prefix, headers=self.headers).json()["data"]["items"][0]
        self.assertTrue(listed["starred"])
        self.assertEqual(listed["usage_count"], 1)
        self.assertIsNotNone(listed["last_used_at"])
        self.client.post(path + "/star", headers=self.headers, json={"starred": False})
        self.assertFalse(self.client.get(self.prefix, headers=self.headers).json()["data"]["items"][0]["starred"])

    def test_rejects_non_png_and_bad_examples(self):
        bad_image = self.client.post(self.prefix, headers=self.headers,
            data={"request_id": uuid4().hex, "name": "양식", "instructions": ""},
            files={"file": ("양식.txt", b"x", "application/octet-stream"),
                   "thumbnail": ("t.png", b"GIF89a", "image/png")})
        self.assertEqual(bad_image.status_code, 422, bad_image.text)
        bad_examples = self.gallery_create(example_questions=json.dumps(["줄\n바꿈"]))
        self.assertEqual(bad_examples.status_code, 422, bad_examples.text)
        too_many = self.gallery_create(example_questions=json.dumps(["질문"] * 9))
        self.assertEqual(too_many.status_code, 422, too_many.text)
        self.assertEqual(self.client.get(self.prefix, headers=self.headers).json()["data"]["items"], [])

