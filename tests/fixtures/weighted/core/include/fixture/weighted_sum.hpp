#pragma once

#include <cstdint>
#include <span>

namespace github_ci_fixture {

// Small, bounded inputs: sum each value multiplied by its one-based position.
std::int64_t weighted_sum(std::span<const int> values);

} // namespace github_ci_fixture
