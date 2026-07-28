export async function findFile(accessToken: string): Promise<string | null> {
  try {
    const url = new URL("https://www.googleapis.com/drive/v3/files");
    url.searchParams.set("q", "name = 'portfolio.json' and trashed = false");
    url.searchParams.set("spaces", "drive");
    url.searchParams.set("fields", "files(id, name)");

    const res = await fetch(url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!res.ok) {
      console.error("findFile error response:", await res.text());
      return null;
    }

    const data = (await res.json()) as { files?: Array<{ id: string; name: string }> };
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
  } catch (err) {
    console.error("Error in findFile:", err);
  }
  return null;
}

export async function downloadFile(accessToken: string, fileId: string): Promise<any[] | null> {
  try {
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!res.ok) {
      console.error("downloadFile error response:", await res.text());
      return null;
    }

    return (await res.json()) as any[];
  } catch (err) {
    console.error("Error in downloadFile:", err);
  }
  return null;
}

export async function uploadFile(
  accessToken: string,
  data: any[],
  fileId?: string | null
): Promise<string | null> {
  try {
    const stringified = JSON.stringify(data, null, 2);

    if (fileId) {
      // Update existing file content
      const url = `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`;
      const res = await fetch(url, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: stringified,
      });

      if (!res.ok) {
        console.error("uploadFile update error response:", await res.text());
        return null;
      }

      const resData = (await res.json()) as { id: string };
      return resData.id;
    } else {
      // Create new file with multipart upload
      const boundary = "foo_bar_baz_boundary";
      const metadata = {
        name: "portfolio.json",
        mimeType: "application/json",
      };

      const multipartBody =
        `\r\n--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: application/json\r\n\r\n` +
        `${stringified}\r\n` +
        `--${boundary}--`;

      const url = "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart";
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
          "Content-Length": String(Buffer.byteLength(multipartBody)),
        },
        body: multipartBody,
      });

      if (!res.ok) {
        console.error("uploadFile create error response:", await res.text());
        return null;
      }

      const resData = (await res.json()) as { id: string };
      return resData.id;
    }
  } catch (err) {
    console.error("Error in uploadFile:", err);
  }
  return null;
}
