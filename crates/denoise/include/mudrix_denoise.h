#pragma once

#include <stddef.h>

typedef struct MudrixDenoiser MudrixDenoiser;

MudrixDenoiser *mudrix_denoise_new(float scale);
float mudrix_denoise_process(MudrixDenoiser *denoiser, float *samples, size_t len);
void mudrix_denoise_free(MudrixDenoiser *denoiser);
