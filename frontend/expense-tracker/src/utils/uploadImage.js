import { API_PATHS } from "./apiPaths";
import axiosInstance from "./axiosInstance";

const UPLOAD_REQUEST_TIMEOUT_MS = 60000;

const uploadImage = async (
  imageFile,
  endpoint = API_PATHS.IMAGE.UPLOAD_IMAGE
) => {
  const formData = new FormData();

  // Append image file to form data
  formData.append("image", imageFile);

  const targetEndpoint =
    typeof endpoint === "string" && endpoint.trim()
      ? endpoint.trim()
      : API_PATHS.IMAGE.UPLOAD_IMAGE;

  try {
    const response = await axiosInstance.post(targetEndpoint, formData, {
      headers: {
        "Content-Type": "multipart/form-data", // Set header for file upload
      },
      timeout: UPLOAD_REQUEST_TIMEOUT_MS,
    });

    return response.data; // Return response data
  } catch (error) {
    if (import.meta.env.DEV) {
      console.warn("Image upload failed:", error?.response?.status || "network-error");
    }
    throw error; // Rethrow error for handling
  }
};

export default uploadImage;